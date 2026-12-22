import { InFlightPromiseDedupe } from '../../../shared/concurrency/in-flight-promise-dedupe'
import { hasSecretStore } from '../../../shared/secure-storage/secret-store'
import { vaultFile, waiting } from './antigravity-profile-upgrade'
import { profileAccounts, SIGN_IN_AGAIN } from './antigravity-profile-accounts'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import { privateEntry } from '../antigravity-private-file'
import { linkMcpLogin } from './agy-mcp-login'
import {
  assertCommitted,
  requireAntigravityProfile,
  antigravityProfileAppDataDir
} from './antigravity-profile-paths'

const launches = new InFlightPromiseDedupe<string | null>(0)
export class PublicationPending extends Error {}
async function awaitPublication(data: string, id?: string) {
  const { load, ptr } = profileAccounts(data)
  for (let attempt = 0; attempt <= 20; attempt++) {
    const state = await load()
    if (state && !state.byId.get(id ?? state.selectedAccountId ?? '')?.pending) {
      return state
    }
    if (
      !attempt &&
      !state &&
      !id &&
      !(await privateEntry(ptr)) &&
      !(await privateEntry(vaultFile(data)))
    ) {
      return null
    }
    if (attempt < 20) {
      await delay(50)
    }
  }
  throw new PublicationPending(waiting)
}
async function launch(data: string, home: string, retry: boolean) {
  const { read, locked, load, publish } = profileAccounts(data)
  if (hasSecretStore()) {
    await read(retry)
  } else if (!(await awaitPublication(data))) {
    return null
  }
  return locked(async () => {
    const state = await load()
    assert(state, waiting)
    await publish(state)
    return state.selectedAccountId
  }, home)
}

export const selectedAgyAccountId = (data: string, userHome = homedir(), retry = true) =>
  launches.run(data, () => launch(data, userHome, retry))

export async function pinnedProfile(data: string, id: string, home: string, retry = true) {
  if (!agyProfileRoutingEnabled()) {
    return requireAntigravityProfile(data, id, home)
  }
  const store = profileAccounts(data)
  const state = hasSecretStore() ? await store.read(retry) : await awaitPublication(data, id)
  const row = state?.byId.get(id)
  assert(row && !row.retiring, 'Antigravity profile is unavailable.')
  assert(!row.needsReauth, SIGN_IN_AGAIN)
  if (row.pending) {
    await store.fill(id)
  }
  const dir = await requireAntigravityProfile(data, id, home)
  await assertCommitted(dir)
  await linkMcpLogin(home, antigravityProfileAppDataDir(dir), () =>
    requireAntigravityProfile(data, id, home)
  )
  return dir
}

export function interactive(argv: string[]) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') {
      break
    }
    if (/^--?(?:p|print|prompt|help|h|version|v|hub|input-format|output-format)(?:=|$)/.test(arg)) {
      return false
    }
    if (
      /^--?(?:i|prompt-interactive|model|agent|add-dir|effort|conversation|r|resume|project|new-project|mode|settings|log-file)$/.test(
        arg
      )
    ) {
      i++
    } else if (
      /^(?:acp|agents?|changelog|conversations|help|install|login|logout|mcp|mic-serve|models|plugins?|remote-control|server|update|usage|version)$/.test(
        arg
      )
    ) {
      return false
    }
  }
  return true
}
