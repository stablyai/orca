import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { ORCA_ACCOUNT_ONLY_HOOK_TRUST } from '../../configuration/toml/config-toml-syntax'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import type {
  CodexHookReviewAction,
  CodexHookReviewChange,
  CodexHookReviewResult
} from '../../../../shared/agent-session/requests/approvals/codex-hook-review'
import type { CodexSession } from './codex-structured-session-state'
import {
  needsHookReview,
  pluginFingerprint,
  readChatHooks,
  sameDeclaration,
  SavedTrust,
  type Hook
} from './codex-hook-review-inventory'

type ReviewSession = Pick<
  CodexSession,
  'threadId' | 'ended' | 'readOnly' | 'codexHome' | 'account' | 'acquisitionGeneration'
> & { connection: Pick<CodexSession['connection'], 'closed' | 'request'> }
type ReviewState = {
  approved: Map<string, Hook>
  review?: { id: string; cwd: string; hooks: Map<string, Hook> }
  busy: boolean
}

function invocation(hook: Hook): string | null {
  if (hook.handlerType === 'command') {
    return hook.command || null
  }
  return hook.handlerType === 'mcpTool' && hook.server && hook.tool
    ? `${hook.server} · ${hook.tool}`
    : null
}

function reviewable(hook: Hook): hook is Hook & { trustStatus: 'modified' | 'untrusted' } {
  return (
    hook.enabled &&
    !hook.isManaged &&
    hook.environmentId == null &&
    // Only local, user-reviewable sources have a matching writable Codex trust store.
    ['user', 'project', 'plugin'].includes(hook.source) &&
    invocation(hook) !== null &&
    (hook.source !== 'plugin' || pluginFingerprint(hook.currentHash) !== null) &&
    (hook.trustStatus === 'modified' || hook.trustStatus === 'untrusted')
  )
}

function canWriteTrust(hook: Hook, session: ReviewSession): boolean {
  // Orca can promote trust from mirrored user hooks into the system home.
  return (
    hook.source !== 'user' ||
    (session.account === 'system' &&
      Boolean(session.codexHome) &&
      resolve(session.codexHome ?? '') === resolve(getSystemCodexHomePath()))
  )
}

function changesFor(
  current: Hook,
  before: Hook | undefined,
  saved: SavedTrust[string] | undefined
): CodexHookReviewChange[] {
  if (current.trustStatus !== 'modified') {
    return []
  }
  const fingerprint = current.source === 'plugin' ? pluginFingerprint(current.currentHash) : null
  const currentDeclaration = fingerprint?.[0] ?? current.currentHash
  const previousDeclaration = saved?.trusted_hash
  const beforeDeclaration =
    before?.source === 'plugin' ? pluginFingerprint(before.currentHash)?.[0] : before?.currentHash
  // Another window or the terminal may have trusted a different version since this snapshot.
  const comparable =
    previousDeclaration &&
    beforeDeclaration === previousDeclaration &&
    before?.source === current.source &&
    before.eventName === current.eventName
      ? before
      : undefined
  const previousContent = saved?.trusted_content_hash
  const changes: CodexHookReviewChange[] = []
  if (fingerprint && previousContent && previousContent !== fingerprint[1]) {
    changes.push('pluginContent')
  }
  if (comparable) {
    if (invocation(current) !== invocation(comparable)) {
      changes.push('command')
    }
    if (current.matcher !== comparable.matcher) {
      changes.push('matcher')
    }
    if (
      current.timeoutSec !== comparable.timeoutSec ||
      current.async !== comparable.async ||
      current.additionalContextLimit !== comparable.additionalContextLimit
    ) {
      changes.push('settings')
    }
  }
  if (
    previousDeclaration &&
    previousDeclaration !== currentDeclaration &&
    !changes.some((change) => change !== 'pluginContent')
  ) {
    changes.push('definition')
  }
  return changes.length ? changes : ['unknown']
}

export function createCodexHookReview<T extends ReviewSession>(
  sessions: ReadonlyMap<string, T>
): (sessionId: string, operation: CodexHookReviewAction) => Promise<CodexHookReviewResult> {
  const states = new WeakMap<T, ReviewState>()
  return async (sessionId, operation) => {
    const session = sessions.get(sessionId)
    if (!session || session.ended || session.readOnly || session.connection.closed) {
      return { status: 'unavailable' }
    }
    const { account, codexHome, acquisitionGeneration, threadId, connection } = session
    const isCurrent = () =>
      sessions.get(sessionId) === session &&
      !session.ended &&
      !session.readOnly &&
      !connection.closed &&
      session.connection === connection &&
      session.threadId === threadId &&
      session.account === account &&
      session.codexHome === codexHome &&
      session.acquisitionGeneration === acquisitionGeneration
    const state: ReviewState = states.get(session) ?? { approved: new Map(), busy: false }
    states.set(session, state)
    if (state.busy || (operation.action === 'trust' && state.review?.id !== operation.reviewId)) {
      return { status: 'stale' }
    }
    state.busy = true
    let writeSent = false
    const request = connection.request.bind(connection)
    try {
      const previous = state.review
      state.review = undefined
      const current = await readChatHooks(request, threadId)
      if (!isCurrent() || !current) {
        return { status: 'unavailable' }
      }
      if (operation.action === 'list') {
        const reviewId = randomUUID()
        const candidates = [...current.hooks.values()].filter(needsHookReview)
        const pending = candidates.filter(reviewable).filter((hook) => canWriteTrust(hook, session))
        const config = pending.some((hook) => hook.trustStatus === 'modified')
          ? await request('config/read', { cwd: current.cwd, includeLayers: false }).catch(
              () => null
            )
          : null
        if (!isCurrent()) {
          return { status: 'unavailable' }
        }
        const saved = SavedTrust.safeParse(config)
        const savedTrust = saved.success ? saved.data.config.hooks.state : undefined
        for (const hook of current.hooks.values()) {
          if (hook.trustStatus === 'trusted') {
            state.approved.set(hook.key, hook)
          }
        }
        state.review = {
          id: reviewId,
          cwd: current.cwd,
          hooks: new Map(pending.map((hook) => [hook.key, hook]))
        }
        return {
          status: 'review',
          reviewId,
          incomplete: current.incomplete || pending.length < candidates.length,
          hooks: pending.map((hook) => ({
            key: hook.key,
            eventName: hook.eventName,
            sourcePath: hook.sourcePath,
            pluginId: hook.pluginId ?? null,
            invocation: invocation(hook) ?? '',
            matcher: hook.matcher ?? null,
            trustStatus: hook.trustStatus,
            changes: changesFor(hook, state.approved.get(hook.key), savedTrust?.[hook.key])
          }))
        }
      }
      const reviewed = previous?.hooks.get(operation.hookKey)
      const fresh = current.hooks.get(operation.hookKey)
      if (
        !previous ||
        previous.cwd !== current.cwd ||
        !reviewed ||
        !fresh ||
        !reviewable(fresh) ||
        !canWriteTrust(fresh, session) ||
        !sameDeclaration(reviewed, fresh) ||
        reviewed.currentHash !== fresh.currentHash
      ) {
        return { status: 'stale' }
      }
      writeSent = true
      await request('config/batchWrite', {
        edits: [
          {
            keyPath: 'hooks.state',
            value: {
              [fresh.key]: { trusted_hash: fresh.currentHash, [ORCA_ACCOUNT_ONLY_HOOK_TRUST]: true }
            },
            mergeStrategy: 'upsert'
          }
        ],
        reloadUserConfig: true
      })
      const after = await readChatHooks(request, threadId)
      const approved = after?.hooks.get(fresh.key)
      if (
        !isCurrent() ||
        after?.cwd !== current.cwd ||
        !approved ||
        !sameDeclaration(approved, fresh) ||
        approved.currentHash !== fresh.currentHash ||
        approved.trustStatus !== 'trusted'
      ) {
        return { status: 'unconfirmed' }
      }
      state.approved.set(approved.key, approved)
      return { status: 'trusted' }
    } catch {
      // Codex may have saved the trust before the request or the read-back failed.
      return { status: writeSent ? 'unconfirmed' : 'failed' }
    } finally {
      state.busy = false
    }
  }
}
