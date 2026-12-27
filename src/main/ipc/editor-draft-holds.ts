import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { PendingEditorReleases } from './pending-editor-releases'
import { onRuntimeEnvironmentStatusPublished } from '../runtime/environments/status/runtime-environment-status-owner'
import { getRuntimeEnvironmentStatusSnapshot } from '../runtime/environments/connections/runtime-environment-request-connections'
import { randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { pureClientDraftTabKey } from '#shared/workspace-session/pure-client-desktop-overlay'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { callRuntimeEnvironment } from '../runtime/environments/requests/runtime-environment-transport-routing'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { changeDraftHold, type DraftRequest } from '../workspaces/removal/desktop-draft-hold'

const reply = lazyZodSchema(() =>
  z.discriminatedUnion('tracked', [
    z.object({ tracked: z.literal(false) }),
    z.object({ tracked: z.literal(true), instance: z.string().min(1), grant: z.string().uuid() })
  ])
)

export function createEditorHolds(runtime: OrcaRuntimeService, directory: string) {
  type ClientHold = {
    windowKey: string
    environment: string | null
    worktreeId: string
    pairingRevision?: number
    proof: string
    grant: string
    instance: string
  }
  const holds = new Map<string, ClientHold>()
  const call = async (
    environment: string | null,
    request: DraftRequest,
    pairingRevision?: number
  ) => {
    if (!environment) {
      return changeDraftHold(runtime, 'local-desktop', request)
    }
    const result = await callRuntimeEnvironment(
      getProfileUserDataPath(),
      environment,
      'layout.draftHold',
      request,
      15000,
      pairingRevision
    )
    if (!result.ok) {
      if (!request.grant && result.error.code === 'method_not_found') {
        return { tracked: false } as const
      }
      throw new Error('Could not verify editor admission')
    }
    return reply.parse(result.result)
  }
  const journal = new PendingEditorReleases(directory)
  const pending = new Set<string>()
  const recovering = new Set<string>()
  let unsubscribe: (() => void) | undefined
  const manager = {
    async acquire(
      windowKey: string,
      environment: string | null,
      worktreeId: string
    ): Promise<string> {
      if (
        !worktreeId ||
        typeof worktreeId !== 'string' ||
        (environment !== null && (typeof environment !== 'string' || !environment))
      ) {
        throw new Error('invalid_argument')
      }
      const proof = randomBytes(32).toString('hex')
      const pairingRevision = environment
        ? getRuntimeEnvironmentStatusSnapshot(environment)?.pairingRevision
        : undefined
      const answer = await call(environment, { worktreeId, proof }, pairingRevision)
      if (!answer.tracked) {
        return ''
      }
      const ticket = randomUUID()
      holds.set(ticket, {
        pairingRevision,
        windowKey,
        environment,
        worktreeId,
        proof,
        instance: answer.instance,
        grant: answer.grant
      })
      return ticket
    },
    async release(windowKey: string, ticket: string): Promise<boolean> {
      const entry = holds.get(ticket)
      if (!entry) {
        return true
      }
      if (entry.windowKey !== windowKey) {
        return false
      }
      const { environment, worktreeId, proof, grant, instance } = entry
      if (environment) {
        const overlay = runtime.parts.layout.remoteServerLayouts.partitions.overlay
        await overlay.ready()
        const keys = await overlay.listUnsavedFiles(environment)
        if (
          !overlay.canVerifyDrafts ||
          keys.some((key) => key.startsWith(pureClientDraftTabKey(worktreeId, ''))) ||
          overlay.draftWorkspaceKeys(environment).includes(worktreeId)
        ) {
          return false
        }
        overlay.flushOrThrow()
      }
      const persisted = environment !== null && entry.pairingRevision !== undefined
      if (persisted) {
        await journal.put(ticket, {
          ...entry,
          environment,
          pairingRevision: entry.pairingRevision!
        })
      }
      try {
        await call(environment, { worktreeId, proof, grant, instance }, entry.pairingRevision)
      } catch (error) {
        if (!environment || entry.pairingRevision === undefined) {
          throw error
        }
        pending.add(ticket)
        watch()
        return false
      }
      if (persisted) {
        await journal.put(ticket)
      }
      pending.delete(ticket)
      if (!pending.size) {
        unsubscribe?.()
        unsubscribe = undefined
      }
      holds.delete(ticket)
      return true
    }
  }
  function retry(environment: string, pairingRevision: number) {
    for (const key of pending) {
      const held = holds.get(key)
      if (
        !held ||
        held.environment !== environment ||
        held.pairingRevision !== pairingRevision ||
        recovering.has(key)
      ) {
        continue
      }
      recovering.add(key)
      void manager
        .release(held.windowKey, key)
        .catch(() => {
          console.warn('[editor] Pending release remains unconfirmed.')
        })
        .finally(() => recovering.delete(key))
    }
  }
  function watch() {
    unsubscribe ??= onRuntimeEnvironmentStatusPublished((snapshot) => {
      if (snapshot.verification === 'verified') {
        retry(snapshot.environmentId, snapshot.pairingRevision)
      }
    })
  }
  void journal
    .restore()
    .then((entries) => {
      if (!entries.size) {
        return
      }
      watch()
      for (const [ticket, entry] of entries) {
        holds.set(ticket, entry)
        pending.add(ticket)
        const snapshot = getRuntimeEnvironmentStatusSnapshot(entry.environment)
        if (snapshot?.verification === 'verified') {
          retry(snapshot.environmentId, snapshot.pairingRevision)
        }
      }
    })
    .catch(() => {
      console.warn('[editor] Pending releases could not be verified. Cleanup remains blocked.')
    })
  return manager
}
