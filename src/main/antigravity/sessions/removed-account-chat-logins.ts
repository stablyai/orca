import { rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { agentSessionLeaseIsReleased } from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { canonicalCooldownPayerId } from '#shared/agent-accounts/account-cooldown-codec'
import { resolveAntigravityLogin } from '../accounts/native-account-match'
import type { StoredAntigravityAccount } from '../accounts/native-account-store'
import { parseAntigravityNativeCredential } from '../credentials/native-credential-codec'
import {
  agyLoginArtifactNames,
  ANTIGRAVITY_UNIFIED_SESSION_FILE
} from '../credentials/native-credential-slot'
import { readAntigravityCredentialFile } from '../credentials/native-file-credentials'
import { AGY_NO_LOGIN_MARKER } from '../login/agy-stranded-login'
import { openPinnedSubdirectory } from '../orca-home/antigravity-orca-home-config-sync'
import { antigravitySessionSlotDir, withAntigravitySlotTurn } from './antigravity-session-store'

export async function removeAccountChatLogins(
  root: string,
  id: string,
  accounts: StoredAntigravityAccount[]
) {
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly) {
    return
  }
  const { store } = host.deps
  const eligible = (record: ReturnType<typeof store.getRecord>) => {
    const launched = record?.launchedAccount?.accountId
    return (
      record?.provider === 'antigravity' &&
      (!launched || canonicalCooldownPayerId('antigravity', launched) === id) &&
      agentSessionLeaseIsReleased(record.lease) &&
      !host.reads.agentRunning(record.sessionId)
    )
  }
  for (const record of store.listRecords()) {
    if (!eligible(record)) {
      continue
    }
    const { sessionId } = record
    const slot = antigravitySessionSlotDir(root, sessionId)
    await host
      .serialize(sessionId, () =>
        withAntigravitySlotTurn(slot, async () => {
          const current = store.getRecord(sessionId)
          if (!eligible(current)) {
            return
          }
          const launched = current?.launchedAccount?.accountId
          await removeSlotCopies(root, slot, id, accounts, Boolean(launched))
        })
      )
      .catch(() => {
        // The at-rest sweep retries after restart, including unreconciled leases.
        console.warn('[antigravity] Could not clean a removed account’s chat login.')
      })
  }
}

async function removeSlotCopies(
  root: string,
  slot: string,
  id: string,
  accounts: StoredAntigravityAccount[],
  launchedOnAccount: boolean
) {
  const pinned = await openPinnedSubdirectory(root, [basename(dirname(slot)), basename(slot)], {
    create: false,
    rejectLinks: true
  })
  if (!pinned) {
    return
  }
  try {
    const folder = pinned.dirPath
    // A login beside the empty marker can be the computer's only copy.
    if (await lstatIfPresent(join(folder, AGY_NO_LOGIN_MARKER))) {
      return
    }
    for (const name of await agyLoginArtifactNames(folder)) {
      if (name === ANTIGRAVITY_UNIFIED_SESSION_FILE) {
        continue
      }
      const path = join(folder, name)
      const raw = await readAntigravityCredentialFile(path)
      if (!raw) {
        continue
      }
      const login = parseAntigravityNativeCredential(raw)
      const owner = resolveAntigravityLogin(accounts, login)
      if (owner.status !== 'match' || owner.account.id !== id) {
        continue
      }
      if (
        !launchedOnAccount &&
        raw !== owner.account.credentials &&
        !(
          login.refreshToken &&
          login.refreshToken ===
            parseAntigravityNativeCredential(owner.account.credentials).refreshToken
        )
      ) {
        continue
      }
      await pinned.assertStillContained()
      await rm(path, { force: true })
    }
  } finally {
    await pinned.close()
  }
}
