import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionClaudeAccount } from '../../../shared/agent-session/lifecycle/accounts/agent-session-claude-account'
import { claudeStateFile } from '../sign-in/claude-account-folder'
import { ClaudeProfileRouter } from '../profiles/routing/claude-profile-router'
import { installClaudeProfileRouter } from '../profiles/routing/claude-profile-installed-router'
import {
  claudeAccountPinFor,
  installClaudeAccountPins
} from '../profiles/routing/claude-account-pins'
import { resolveStructuredClaudeAccountHomePath } from '../../runtime/agent-session/environment/structured-agent-account-home'
import { claudeLaunchResumesTranscript } from '../../claude/structured/launch/claude-structured-launch-home'
import { readClaudeChatAccount } from './claude-chat-account'

const NOW = 1_800_000_000_000
const BOT_HOME = { workspaceId: 'bot-home', wslDistro: null }
const PLAIN = { workspaceId: 'plain', wslDistro: null }
let root: string
let settings: ReturnType<typeof getDefaultSettings>
let router: ClaudeProfileRouter

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-claude-chat-account-'))
  settings = getDefaultSettings(root)
  settings.claudeManagedAccounts = ['work', 'personal', 'spare'].map((id) => ({
    id,
    email: `${id}@example.test`,
    authMethod: 'subscription-oauth',
    managedAuthPath: '',
    createdAt: NOW,
    lastAuthenticatedAt: NOW,
    updatedAt: NOW
  }))
  settings.managedAccountDisplayNames = { claude: { work: 'Work' } }
  settings.activeClaudeManagedAccountId = 'personal'
  router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome: root,
    env: {},
    refreshWaitMs: 1,
    runSetup: () => new Promise<never>(() => {})
  })
  for (const id of ['work', 'personal', 'spare']) {
    const home = router.accountHome(id)
    await mkdir(home, { recursive: true })
    await writeFile(join(dirname(home), 'profile.json'), '{}')
    await writeFile(
      claudeStateFile(home, root),
      JSON.stringify({ oauthAccount: { emailAddress: `${id}@example.test` } })
    )
  }
  installClaudeProfileRouter(router)
})

afterEach(async () => {
  installClaudeProfileRouter(undefined)
  installClaudeAccountPins(undefined)
  await rm(root, { recursive: true, force: true })
})

async function writeTranscript(accountId: string, sessionId: string): Promise<void> {
  const bucket = join(router.accountHome(accountId), 'projects', '-repo')
  await mkdir(bucket, { recursive: true })
  await writeFile(join(bucket, `${sessionId}.jsonl`), '{}\n')
}

function recordOf(
  head: { sessionId: string; leaf: string | null } | null,
  rewind?: AgentSessionRecord['rewind']
) {
  return {
    rewind,
    providerHandleChain: head
      ? [
          {
            linkId: 'link-1',
            handle: claudeProviderHandle(head.sessionId, head.leaf),
            origin: 'resumed' as const,
            mintedAtFence: 0,
            observedAt: NOW
          }
        ]
      : []
  }
}

/** The chip's read, with the launch home the host resolves for this chat's next start. */
async function chipFor(input: {
  location: { workspaceId: string; wslDistro: null }
  sessionId: string
  createdOn: string
  head: { sessionId: string; leaf: string | null } | null
  rewind?: AgentSessionRecord['rewind']
}): Promise<{ chip: AgentSessionClaudeAccount; launchHome: string; recordHome: string }> {
  const pin = claudeAccountPinFor(input.location, input.sessionId)
  const launchHome = await resolveStructuredClaudeAccountHomePath({
    launchEnv: {},
    wslDistro: null,
    purpose: 'identity',
    pinnedAccountId: pin,
    getClaudeConfigDirectory: () => null
  })
  const recordHome = router.accountHome(input.createdOn)
  const chip = await readClaudeChatAccount({
    record: recordOf(input.head, input.rewind),
    router,
    settings,
    launchHome,
    recordHome,
    launchAccountId: pin ?? settings.activeClaudeManagedAccountId
  })
  return { chip, launchHome, recordHome }
}

const runsOn = (chip: AgentSessionClaudeAccount) =>
  chip.status === 'ok' && chip.runsOn.kind === 'managed' ? chip.runsOn.accountId : chip

it('names the account a new chat will start on: --account, then bot pin, then host selection', async () => {
  installClaudeAccountPins({
    bot: (workspaceId) => (workspaceId === 'bot-home' ? 'work' : null),
    launch: (sessionId) => (sessionId === 'flagged' ? 'personal' : null)
  })
  const fresh = (location: typeof PLAIN, sessionId: string) =>
    chipFor({ location, sessionId, createdOn: 'personal', head: null }).then((r) => r.chip)

  // Host selects personal; a plain chat follows it.
  expect(runsOn(await fresh(PLAIN, 'plain'))).toBe('personal')
  settings.activeClaudeManagedAccountId = 'work'
  expect(runsOn(await fresh(PLAIN, 'plain'))).toBe('work')
  // The bot pin beats the selection; --account beats the bot pin.
  settings.activeClaudeManagedAccountId = 'personal'
  expect(runsOn(await fresh(BOT_HOME, 'plain'))).toBe('work')
  expect(runsOn(await fresh(BOT_HOME, 'flagged'))).toBe('personal')
  expect(await fresh(PLAIN, 'plain')).toMatchObject({ history: null, mismatch: false })
})

it('shows an existing chat on the account that holds its history, and warns exactly when a send is refused', async () => {
  installClaudeAccountPins({ bot: () => null, launch: () => null })
  await writeTranscript('personal', 'chat-1')
  const chat = { location: PLAIN, sessionId: 'orca-1', createdOn: 'personal' }

  const same = await chipFor({ ...chat, head: { sessionId: 'chat-1', leaf: 'leaf-1' } })
  expect(same.chip).toMatchObject({
    status: 'ok',
    runsOn: { kind: 'managed', accountId: 'personal' },
    history: { kind: 'managed', accountId: 'personal' },
    mismatch: false
  })

  // The host now selects work; the chat's history stays in personal.
  settings.activeClaudeManagedAccountId = 'work'
  const moved = await chipFor({ ...chat, head: { sessionId: 'chat-1', leaf: 'leaf-1' } })
  expect(moved.chip).toMatchObject({
    status: 'ok',
    runsOn: { kind: 'managed', accountId: 'work', displayName: 'Work' },
    history: { kind: 'managed', accountId: 'personal' },
    mismatch: true
  })
  // Same facts as the send's refusal.
  await expect(
    claudeLaunchResumesTranscript({
      router,
      leafUuid: 'leaf-1',
      providerSessionId: 'chat-1',
      claudeConfigDir: moved.launchHome,
      recordHome: moved.recordHome
    })
  ).rejects.toMatchObject({ reason: 'historyInOtherAccount' })

  // Without a resume leaf the send starts fresh, so there is nothing to warn about.
  const noLeaf = await chipFor({ ...chat, head: { sessionId: 'chat-1', leaf: null } })
  expect(noLeaf.chip).toMatchObject({ history: { accountId: 'personal' }, mismatch: false })
  await expect(
    claudeLaunchResumesTranscript({
      router,
      leafUuid: null,
      providerSessionId: 'chat-1',
      claudeConfigDir: noLeaf.launchHome,
      recordHome: noLeaf.recordHome
    })
  ).resolves.toBe(false)
})

it('finds history in the folder the chat last launched from, as the send does', async () => {
  // The chat last ran under a System default folder no account owns; its transcript is there.
  const lastHome = join(root, 'old-default')
  const bucket = join(lastHome, 'projects', '-repo')
  await mkdir(bucket, { recursive: true })
  await writeFile(join(bucket, 'chat-3.jsonl'), '{}\n')
  const launchHome = router.accountHome('personal')
  const chip = await readClaudeChatAccount({
    record: {
      ...recordOf({ sessionId: 'chat-3', leaf: 'leaf-3' }),
      launchedAccount: { fence: 1, accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: lastHome } }
    },
    router,
    settings,
    launchHome,
    recordHome: launchHome,
    folderLogin: async () => null
  })
  expect(chip).toMatchObject({ history: { kind: 'system' }, mismatch: true })
  await expect(
    claudeLaunchResumesTranscript({
      router,
      leafUuid: 'leaf-3',
      providerSessionId: 'chat-3',
      claudeConfigDir: launchHome,
      recordHome: launchHome,
      launchedHome: lastHome
    })
  ).rejects.toMatchObject({ reason: 'historyInOtherAccount' })
})

it("names a folder left in the profiles folder as a removed account, not the selection's", async () => {
  installClaudeAccountPins({ bot: () => null, launch: () => null })
  await writeTranscript('personal', 'chat-2')
  settings.activeClaudeManagedAccountId = 'work'
  // The account's settings row is gone; its folder (and the chat's history) is still on disk.
  settings.claudeManagedAccounts = settings.claudeManagedAccounts.filter(
    (account) => account.id !== 'personal'
  )
  const { chip } = await chipFor({
    location: PLAIN,
    sessionId: 'orca-2',
    createdOn: 'personal',
    head: { sessionId: 'chat-2', leaf: 'leaf-2' }
  })
  expect(chip).toMatchObject({ history: { kind: 'other' }, mismatch: true })
})

it('names a configured Claude folder outside the profiles folder as System default, with its login', async () => {
  const configured = join(root, 'custom-claude')
  const chip = await readClaudeChatAccount({
    record: recordOf(null),
    router,
    settings,
    launchHome: configured,
    recordHome: configured,
    folderLogin: async (configDir) =>
      configDir === configured
        ? { email: 'work@example.test', organizationUuid: null, organizationName: null }
        : null
  })
  expect(chip).toMatchObject({
    runsOn: { kind: 'system', signedInAs: { accountId: 'work' } },
    mismatch: false
  })
})

it('judges a pending rewind by the fork the send starts, as the launch does', async () => {
  installClaudeAccountPins({ bot: () => null, launch: () => null })
  // The chat was rewound in personal; the host now selects work.
  await writeTranscript('personal', 'chat-3')
  settings.activeClaudeManagedAccountId = 'work'
  const rewind = (throughEntryId?: string): AgentSessionRecord['rewind'] => ({
    operationId: 'op-1',
    callerKey: 'caller-1',
    itemId: 'item-1',
    expectedEpoch: 'epoch-1',
    phase: 'provider-succeeded',
    providerFork: {
      sessionId: 'fork-3',
      sourceSessionId: 'chat-3',
      ...(throughEntryId ? { throughEntryId } : {}),
      replacesSessionId: 'chat-3'
    }
  })
  const chat = {
    location: PLAIN,
    sessionId: 'orca-3',
    createdOn: 'personal',
    head: { sessionId: 'chat-3', leaf: 'leaf-3' }
  }
  // Rewound through the first prompt: nothing is kept, so the send starts fresh on work.
  const empty = await chipFor({ ...chat, rewind: rewind() })
  expect(empty.chip).toMatchObject({ history: null, mismatch: false })
  // Rewound to an entry: the fork copies personal's transcript, which work cannot read.
  const kept = await chipFor({ ...chat, rewind: rewind('entry-1') })
  expect(kept.chip).toMatchObject({ history: { accountId: 'personal' }, mismatch: true })
})

it("names the account holding a materialized rewind fork, not its source's", async () => {
  installClaudeAccountPins({ bot: () => null, launch: () => null })
  // Rewound in personal, the fork was copied into work; the host now selects spare.
  await writeTranscript('personal', 'chat-4')
  await writeTranscript('work', 'fork-4')
  settings.activeClaudeManagedAccountId = 'spare'
  const { chip, launchHome, recordHome } = await chipFor({
    location: PLAIN,
    sessionId: 'orca-4',
    createdOn: 'work',
    head: { sessionId: 'chat-4', leaf: 'leaf-4' },
    rewind: {
      operationId: 'op-4',
      callerKey: 'caller-4',
      itemId: 'item-4',
      expectedEpoch: 'epoch-4',
      phase: 'provider-succeeded',
      providerFork: {
        sessionId: 'fork-4',
        sourceSessionId: 'chat-4',
        throughEntryId: 'entry-4',
        replacesSessionId: 'chat-4'
      }
    }
  })
  expect(chip).toMatchObject({ history: { accountId: 'work' }, mismatch: true })
  // The send is refused on the same facts: spare reads neither the fork nor its source.
  await expect(
    claudeLaunchResumesTranscript({
      router,
      leafUuid: 'entry-4',
      providerSessionId: 'chat-4',
      claudeConfigDir: launchHome,
      recordHome
    })
  ).rejects.toMatchObject({ reason: 'historyInOtherAccount' })
})

it('follows a completed rewind whose fork became the head, as the launch does', async () => {
  installClaudeAccountPins({ bot: () => null, launch: () => null })
  // Completion made the fork (copied into work) the chat's head, with its own resume cursor.
  await writeTranscript('work', 'fork-5')
  settings.activeClaudeManagedAccountId = 'spare'
  const completed = {
    location: PLAIN,
    sessionId: 'orca-5',
    createdOn: 'work',
    head: { sessionId: 'fork-5', leaf: 'cursor-5' },
    rewind: {
      operationId: 'op-5',
      callerKey: 'caller-5',
      itemId: 'item-5',
      expectedEpoch: 'epoch-5',
      phase: 'completed',
      providerFork: {
        sessionId: 'fork-5',
        sourceSessionId: 'chat-5',
        throughEntryId: 'entry-5',
        materialized: true,
        resumeCursor: 'cursor-5',
        replacesSessionId: 'chat-5'
      }
    }
  } as const
  const onSpare = await chipFor(completed)
  expect(onSpare.chip).toMatchObject({ history: { accountId: 'work' }, mismatch: true })
  await expect(
    claudeLaunchResumesTranscript({
      router,
      leafUuid: 'cursor-5',
      providerSessionId: 'fork-5',
      claudeConfigDir: onSpare.launchHome,
      recordHome: onSpare.recordHome
    })
  ).rejects.toMatchObject({ reason: 'historyInOtherAccount' })
  // Back on work, the fork resumes there and nothing warns.
  settings.activeClaudeManagedAccountId = 'work'
  const onWork = await chipFor(completed)
  expect(onWork.chip).toMatchObject({ history: { accountId: 'work' }, mismatch: false })
  await expect(
    claudeLaunchResumesTranscript({
      router,
      leafUuid: 'cursor-5',
      providerSessionId: 'fork-5',
      claudeConfigDir: onWork.launchHome,
      recordHome: onWork.recordHome
    })
  ).resolves.toBe(true)
})

it('says which account a chat is pinned to, and that it was removed, whatever the folder shows', async () => {
  const read = () =>
    readClaudeChatAccount({
      record: recordOf(null),
      router,
      settings,
      launchHome: router.accountHome('personal'),
      recordHome: router.accountHome('personal'),
      launchAccountId: 'work',
      pinned: true
    })
  expect(await read()).toMatchObject({ pin: { accountId: 'work', saved: true } })
  settings.claudeManagedAccounts = settings.claudeManagedAccounts.filter(
    (account) => account.id !== 'work'
  )
  expect(await read()).toMatchObject({ pin: { accountId: 'work', saved: false } })
  settings.claudeManagedAccounts = []
  expect(await read()).toEqual({ status: 'none', pin: { accountId: 'work', saved: false } })
})
