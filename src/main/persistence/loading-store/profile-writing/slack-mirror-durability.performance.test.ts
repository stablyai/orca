import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ExternalConversationLink } from '../../../../shared/connectors/external-conversation-link'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { createSlackMirror } from '../../../external-conversations/slack-mirror-installation'
import type { SlackMirrorCloud } from '../../../external-conversations/slack-mirror-cloud'
import * as hostRegistry from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readGitHubCacheDatabase } from '../github-cache/github-cache-database'
import { openWritableProfileStateDatabase } from '../../profile-state/database/profile-state-database'
import { hashProfileStatePayload } from '../../profile-state/documents/profile-state-document-validation'
import { readProfileStateRevision } from '../../profile-state/database/profile-state-revision'
import { PROFILE_STATE_META_REVISION } from '../../profile-state/database/profile-state-database-schema'
import { withProfileStateWriteTransaction } from '../../profile-state/database/profile-state-write-transaction'
import { fixture } from './profile-state-delayed-authority-fixture'

const original: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'Update staging' }]
}
const revised: AgentJournalMessageItem = {
  ...original,
  typedBy: { by: 'device', deviceId: 'phone', account: 'Sam' },
  blocks: [{ type: 'text', text: 'Update production' }]
}

let appDir: string | undefined
afterEach(() => {
  vi.useRealTimers()
  if (appDir) {
    rmSync(appDir, { recursive: true, force: true })
    appDir = undefined
  }
})

it('keeps a reply added while the Slack checkpoint waits behind a routine profile save', async () => {
  appDir = mkdtempSync(join(tmpdir(), 'orca-slack-capture-'))
  installFakeAppEnvironment({ getPath: () => appDir! })
  const { store, authority, readState, path } = await fixture()
  const group = store.createProjectGroup({
    name: 'Fixture',
    parentPath: appDir,
    connectionId: null,
    parentGroupId: null,
    createdFrom: 'manual'
  })
  const folder = store.createFolderWorkspace({ projectGroupId: group.id, folderPath: appDir })
  const key = agentJournalSubmissionKey('original')
  const link: ExternalConversationLink = {
    source: 'slack',
    externalId: 'T1:C9:1700000000.000001:U5',
    sessionId: 'chat',
    agent: 'claude',
    paneKey: 'native-chat:chat',
    bot: { kind: 'bot', botId: 'bot' },
    createdAt: 1,
    mirrorPosts: { [key]: { state: 'posting', at: 1 } }
  }
  store.updateFolderWorkspace(folder.id, { externalConversations: [link] })
  await store.flushPendingOrThrowAsync()

  const blocked = authority.pause()
  store.updateFolderWorkspace(folder.id, { comment: 'Prior write paused' })
  const prior = store.flushPendingOrThrowAsync({ trackedOnly: true, profileOnly: true })
  await blocked.started.promise
  const routine = store.flushPendingOrThrowAsync({ trackedOnly: true, profileOnly: true })
  const checkpoint = store.writeSlackMirror(
    { type: 'folder', folderWorkspaceId: folder.id },
    () => ({
      folderId: folder.id,
      externalId: link.externalId,
      sessionId: link.sessionId,
      botId: 'bot',
      firstKey: key,
      previousKey: key,
      payload: JSON.stringify({
        link: store.getFolderWorkspace(folder.id)?.externalConversations?.[0],
        postKey: key
      })
    })
  )
  const held = [
    { event: { kind: 'turn-ended', lastAssistantMessage: 'The work finished' }, waiting: [key] }
  ]
  store.updateFolderWorkspace(folder.id, { externalConversations: [{ ...link, mirrorHeld: held }] })
  blocked.finish.resolve()

  expect(await checkpoint).toBe(true)
  await Promise.all([prior, routine])
  const saved = readState().folderWorkspaces.find((entry: { id: string }) => entry.id === folder.id)
  expect(saved.externalConversations[0].mirrorHeld).toEqual(held)
  store.updateFolderWorkspace(folder.id, { comment: 'Fold the saved reply into the folder' })
  await store.flushPendingOrThrowAsync({ trackedOnly: true, profileOnly: true })
  const legacy = openWritableProfileStateDatabase(path, 'coordination-test')
  try {
    const pending = legacy.db
      .prepare("SELECT key FROM profile_state_meta WHERE key GLOB 'slack-mirror:*'")
      .all()
    expect(pending).toEqual([])
    const row = legacy.db
      .prepare("SELECT payload FROM profile_state_documents WHERE domain='folderWorkspaces'")
      .get()
    const folderInLegacyFormat = JSON.parse(String(row?.payload)).find(
      (entry: { id: string }) => entry.id === folder.id
    )
    expect(folderInLegacyFormat.externalConversations[0].mirrorHeld).toEqual(held)
  } finally {
    legacy.db.close()
  }
})

it.each([100, 1_000])(
  'persists overlapping Slack replacements with %i unrelated linked folders',
  async (population) => {
    appDir = mkdtempSync(join(tmpdir(), 'orca-slack-durability-'))
    installFakeAppEnvironment({ getPath: () => appDir! })
    const { store, authority, readState, path, dataFile } = await fixture()
    const group = store.createProjectGroup({
      name: 'Slack fixture',
      parentPath: appDir,
      connectionId: null,
      parentGroupId: null,
      createdFrom: 'manual'
    })
    const knownPosts = Object.fromEntries(
      Array.from({ length: 100 }, (_, i) => [
        agentJournalSubmissionKey(`seed-${i}`),
        { state: 'posted' as const, at: 1 }
      ])
    )
    const addThread = (i: number, populated: boolean) => {
      const folder = store.createFolderWorkspace({
        projectGroupId: group.id,
        folderPath: appDir,
        name: `Thread ${i}`
      })
      const post = agentJournalSubmissionKey(`before-${i}`)
      const link: ExternalConversationLink = {
        source: 'slack',
        externalId: `T1:C9:1700000000.${i}:U5`,
        sessionId: `session-${i}`,
        agent: 'claude',
        paneKey: `native-chat:session-${i}`,
        bot: { kind: 'bot', botId: 'test-bot' },
        mirror: true,
        mirrorChosen: true,
        createdAt: 1,
        mirrorPosts: populated ? knownPosts : { [post]: { state: 'posted', at: 1 } }
      }
      store.updateFolderWorkspace(folder.id, { externalConversations: [link] })
      return { folder, link, post }
    }
    const targets = [addThread(0, false), addThread(1, false)]
    for (let i = 0; i < population; i++) {
      addThread(i + 2, true)
    }
    const cached = Object.fromEntries(
      Array.from({ length: population * 7.5 }, (_, i) => [
        `owner/repo#${i}`,
        { data: null, fetchedAt: 1700000000000 }
      ])
    )
    store.setGitHubCache({ pr: cached, issue: {} })
    await store.flushPendingOrThrowAsync()
    expect(readGitHubCacheDatabase(dataFile).cache?.pr['owner/repo#0']).toBeDefined()

    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      store.setGitHubCache({
        pr: { ...cached, 'owner/repo#new': { data: null, fetchedAt: Date.now() } },
        issue: {}
      })
      authority.captures.length = 0
      authority.patchCaptures.length = 0
      const deletesEntered = Promise.withResolvers<void>()
      const finishDeletes = Promise.withResolvers<void>()
      const postsEntered = Promise.withResolvers<void>()
      const calls: string[] = []
      const cloud: SlackMirrorCloud = {
        cloudFeatures: () => new Set(['slack.mirror']),
        call: async (route, _body, schema) => {
          const deleting = route.endsWith('/delete')
          calls.push(deleting ? 'delete' : 'post')
          if (calls.length === 2) {
            deletesEntered.resolve()
          } else if (calls.length === 4) {
            postsEntered.resolve()
          }
          if (deleting) {
            await finishDeletes.promise
          }
          return { ok: true, value: schema.parse(deleting ? undefined : { ts: '1.2' }) }
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this path only reads the two submitted bodies; the real mirror, Store, and SQLite authority are used.
      vi.spyOn(hostRegistry, 'getStructuredAgentSessionHost').mockReturnValue({
        journalReads: async () => ({
          submissionBody: async (id: string) => (id.startsWith('before-') ? original : revised)
        })
      } as unknown as NonNullable<ReturnType<typeof hostRegistry.getStructuredAgentSessionHost>>)
      const mirror = createSlackMirror(store, {
        cloud: () => cloud,
        orcaName: () => 'Sam',
        botSetting: () => undefined,
        emitTurnEnd: () => true,
        signal: new AbortController().signal
      })
      for (const [i, { folder, link }] of targets.entries()) {
        mirror.admitted({
          sessionId: link.sessionId,
          workspaceId: folderWorkspaceKey(folder.id),
          clientMessageId: `after-${i}`,
          body: revised,
          joinsRunningTurn: false,
          firstAdmittedAs: `before-${i}`
        })
      }
      await deletesEntered.promise
      expect(calls).toEqual(['delete', 'delete'])

      const state = readState()
      for (const { folder, post } of targets) {
        const recovered = state.folderWorkspaces.find(
          (entry: { id: string }) => entry.id === folder.id
        )
        expect(recovered.externalConversations[0].mirrorPosts[post]).toMatchObject({
          replacePending: true,
          state: 'posting'
        })
      }
      finishDeletes.resolve()
      await postsEntered.promise
      expect(calls).toEqual(['delete', 'delete', 'post', 'post'])

      const bytes = authority.slackCaptures.reduce(
        (sum, write) => sum + Buffer.byteLength(write.payload),
        0
      )
      const fullDomains = authority.captures.flat().map(({ domain }) => domain)
      const fullBytes = authority.captures
        .flat()
        .reduce((sum, write) => sum + Buffer.byteLength(write.payload ?? ''), 0)
      const forcedCache = Boolean(readGitHubCacheDatabase(dataFile).cache?.pr['owner/repo#new'])
      console.log(
        JSON.stringify({
          population,
          postRecords: population * 100,
          checkpointBytes: bytes,
          fullDomains,
          fullBytes,
          forcedCache
        })
      )
      expect.soft(fullDomains).toEqual([])
      expect.soft(authority.patchCaptures).toEqual([])
      expect.soft(authority.slackCaptures).toHaveLength(4)
      expect.soft(bytes).toBeGreaterThan(0)
      expect.soft(bytes).toBeLessThan(4_096)
      expect.soft(forcedCache).toBe(false)

      const legacy = openWritableProfileStateDatabase(path, 'coordination-test')
      try {
        const row = legacy.db
          .prepare("SELECT payload FROM profile_state_documents WHERE domain='folderWorkspaces'")
          .get()
        const raw = JSON.parse(String(row?.payload))
        for (const { folder, post } of targets) {
          const saved = raw.find((entry: { id: string }) => entry.id === folder.id)
          expect.soft(Object.keys(saved.externalConversations[0].mirrorPosts)).toEqual([post])
        }
        if (authority.slackCaptures.length === 4) {
          // The shipped old writer only reads and writes the original JSON domain. Simulate it
          // saving one other folder after an interrupted handover, and leaving these posts alone.
          const other = raw.find((entry: { name: string }) => entry.name === 'Thread 2')
          other.comment = 'Saved by older Orca'
          const payload = JSON.stringify(raw)
          withProfileStateWriteTransaction(legacy.db, () => {
            const revision = readProfileStateRevision(legacy.db) + 1
            legacy.db
              .prepare(`UPDATE profile_state_documents SET payload=?, content_hash=?, revision=?
              WHERE domain='folderWorkspaces'`)
              .run(payload, hashProfileStatePayload(payload), revision)
            legacy.db
              .prepare('UPDATE profile_state_meta SET value=? WHERE key=?')
              .run(String(revision), PROFILE_STATE_META_REVISION)
          })
          expect(
            readState().folderWorkspaces.find(
              (entry: { name: string }) => entry.name === 'Thread 2'
            ).comment
          ).toBe('Saved by older Orca')
        }
      } finally {
        legacy.db.close()
      }
      for (const [i, { folder }] of targets.entries()) {
        const recovered = readState().folderWorkspaces.find(
          (entry: { id: string }) => entry.id === folder.id
        )
        expect(
          recovered.externalConversations[0].mirrorPosts[agentJournalSubmissionKey(`after-${i}`)]
        ).toMatchObject({ state: 'posting' })
      }
    } finally {
      vi.useRealTimers()
    }
  },
  45_000
)
