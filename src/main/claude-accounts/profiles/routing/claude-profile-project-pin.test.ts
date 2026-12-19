import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { installWorkspaceAccountPinStore } from '../../../providers/accounts/workspace-account-pin'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { pinnedClaudePointer } from './claude-profile-project-pin'
import {
  pointerEpochs,
  reconcileRetiredPointersAgain,
  refreshPinnedClaudePointers
} from './claude-profile-pointer-refresh'
import { claudeHostLaunchPreparation } from './claude-account-usage-preparation'
import { ClaudeProfileRouter, type ClaudeProfileRouterSettings } from './claude-profile-router'

const roots: string[] = []
const account: ClaudeManagedAccount = {
  id: 'acct-a',
  email: 'a@example.com',
  managedAuthPath: '',
  authMethod: 'subscription-oauth',
  createdAt: 0,
  updatedAt: 0,
  lastAuthenticatedAt: 0
}
afterEach(() => {
  installWorkspaceAccountPinStore(undefined)
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
})

it('leaves an open pinned pane refusing, not on System default, after its account is removed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-pin-'))
  roots.push(root)
  const settings: ClaudeProfileRouterSettings = {
    claudeManagedAccounts: [account],
    activeClaudeManagedAccountId: null,
    agentStatusHooksEnabled: false,
    disabledTuiAgents: []
  }
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: join(root, 'data'),
    userHome: join(root, 'home'),
    env: {}
  })
  mkdirSync(router.accountHome('acct-a'), { recursive: true })
  installWorkspaceAccountPinStore({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pin reads only claudeAccountId
    getFolderWorkspace: () => ({ claudeAccountId: 'acct-a' }) as never,
    getRepoForHost: () => undefined,
    peekWorktreeMetaForHost: () => undefined
  })

  const pin = pinnedClaudePointer(router, { worktreeId: 'folder:f1' }, router.pointerPath)
  expect(readFileSync(pin.pointer, 'utf8')).toBe(router.accountHome('acct-a'))

  await router.removeAccount('acct-a')

  expect(readFileSync(pin.pointer, 'utf8')).toBe('unavailable')

  // A launch that captured the account before removal finishes setup, which recreates its folder.
  mkdirSync(router.accountHome('acct-a'), { recursive: true })
  expect(() => claudeHostLaunchPreparation(router, null, 'acct-a')).toThrow()
  expect(readFileSync(pin.pointer, 'utf8')).toBe('unavailable')
})

it('leaves an open pane pinned through System default refusing when its pointer cannot be refreshed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-pin-'))
  roots.push(root)
  const profiles = join(root, 'claude-profiles')
  mkdirSync(profiles)
  const pointer = join(profiles, 'pinned-account-acct-a')
  // Empty: System default covered the account when the pane opened.
  writeFileSync(pointer, '')
  await refreshPinnedClaudePointers({
    pointerPath: join(profiles, 'pointer'),
    accountHome: (id) => join(profiles, id),
    coveredBySystemDefault: () => {
      throw new Error('System default login unreadable')
    },
    savedAccount: () => account,
    routedHome: () => null,
    removalLock: { wait: () => undefined },
    shellEnvResolved: true
  })
  expect(readFileSync(pointer, 'utf8')).not.toBe('')
  expect(readFileSync(pointer, 'utf8')).not.toMatch(/^(\/|[A-Za-z]:)/)
})

it('keeps an open pane refusing when System default stops covering an account whose folder is gone', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-pin-'))
  roots.push(root)
  const profiles = join(root, 'claude-profiles')
  mkdirSync(profiles)
  const pointer = join(profiles, 'pinned-account-acct-a')
  // Empty: System default covered the account when the pane opened; its own folder never existed.
  writeFileSync(pointer, '')
  await refreshPinnedClaudePointers({
    pointerPath: join(profiles, 'pointer'),
    accountHome: (id) => join(profiles, id),
    coveredBySystemDefault: () => false,
    savedAccount: () => account,
    routedHome: () => null,
    removalLock: { wait: () => undefined },
    shellEnvResolved: true
  })
  // An absolute path would make the shell's `claude` create the folder and run without a login.
  expect(readFileSync(pointer, 'utf8')).not.toBe('')
  expect(readFileSync(pointer, 'utf8')).not.toMatch(/^(\/|[A-Za-z]:)/)
})

it('restores at start a pointer a removal retired but never finished, and only then', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-pin-'))
  roots.push(root)
  const router = new ClaudeProfileRouter({
    getSettings: () => ({
      claudeManagedAccounts: [account],
      activeClaudeManagedAccountId: null,
      agentStatusHooksEnabled: false,
      disabledTuiAgents: []
    }),
    dataRoot: join(root, 'data'),
    userHome: join(root, 'home'),
    env: {}
  })
  mkdirSync(router.accountHome('acct-a'), { recursive: true })
  const pointer = join(root, 'data', 'claude-profiles', 'pinned-account-acct-a')
  writeFileSync(pointer, 'unavailable')

  await router.writePointer()
  expect(readFileSync(pointer, 'utf8')).toBe(router.accountHome('acct-a'))

  writeFileSync(pointer, 'unavailable')
  await router.writePointer()
  expect(readFileSync(pointer, 'utf8')).toBe('unavailable')

  // A failed removal that could not restore its pointer asks for one more reconciliation.
  reconcileRetiredPointersAgain()
  await router.writePointer()
  expect(readFileSync(pointer, 'utf8')).toBe(router.accountHome('acct-a'))
})

it.skipIf(process.platform === 'win32')(
  'leaves start reconciliation incomplete when a retired account folder cannot be checked',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'claude-pin-'))
    roots.push(root)
    const profiles = join(root, 'claude-profiles')
    mkdirSync(profiles)
    writeFileSync(join(profiles, 'pinned-account-acct-a'), 'unavailable')
    // A self-referencing link fails stat with ELOOP, which proves nothing about the folder.
    symlinkSync(join(profiles, 'acct-a'), join(profiles, 'acct-a'))
    const complete = await refreshPinnedClaudePointers(
      {
        pointerPath: join(profiles, 'pointer'),
        accountHome: (id) => join(profiles, id),
        coveredBySystemDefault: () => false,
        savedAccount: () => account,
        routedHome: () => null,
        removalLock: { wait: () => undefined },
        shellEnvResolved: true
      },
      { removing: () => false }
    )
    expect(complete).toBe(false)
    expect(readFileSync(join(profiles, 'pinned-account-acct-a'), 'utf8')).toBe('unavailable')
  }
)

it('leaves an empty route a launch published during a failed refresh in place', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-pin-'))
  roots.push(root)
  const profiles = join(root, 'claude-profiles')
  mkdirSync(profiles)
  const pointer = join(profiles, 'pinned-account-acct-a')
  writeFileSync(pointer, '')
  await refreshPinnedClaudePointers({
    pointerPath: join(profiles, 'pointer'),
    accountHome: (id) => join(profiles, id),
    coveredBySystemDefault: () => {
      // A launch publishes its checked empty route, then this refresh fails.
      pointerEpochs.set(pointer, (pointerEpochs.get(pointer) ?? 0) + 1)
      throw new Error('System default login unreadable')
    },
    savedAccount: () => account,
    routedHome: () => null,
    removalLock: { wait: () => undefined },
    shellEnvResolved: true
  })
  expect(readFileSync(pointer, 'utf8')).toBe('')
})
