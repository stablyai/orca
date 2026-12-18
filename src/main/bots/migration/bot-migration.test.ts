// @orca-isolated-worker -- Suite owns isolated SQL worker bundles per synthetic host directory.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  BotMoveUncertainFinalizationError,
  coordinateBotMoveAbortOrRestore,
  coordinateBotMoveConfirm,
  coordinateBotMoveFinishRecovery,
  coordinateBotMoveStage
} from '../../../shared/bots/bot-migration-coordinator'
import type { BotMoveWorkspaceResolutionInput } from '../../../shared/rpc-contract/bots-move-params'
import { buildStructuredAgentSessionProviderHandoffText } from '../../native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff'
import { journalSqlReads } from '../../native-chat/agent-session-journal/journal-sql-reads'
import { readJournalSqlPoint } from '../../native-chat/agent-session-journal/journal-sql-point-read'
import { withTestAgentSessionDatabase } from '../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { assertBotNotMoveFenced, BotMigrationFencedError } from './bot-migration-fence'
import {
  makeFolderWorkspaceFixture,
  makeTestAutomation,
  makeTestAutomationRun,
  makeTestBot,
  makeTestWorktreeMeta
} from './bot-migration-test-fixtures'
import { cleanupSyntheticHosts, createSyntheticHost } from './bot-migration-test-harness'
import { seedSourceBotData } from './bot-migration-test-seed'

installFakeAppEnvironment()

afterEach(cleanupSyntheticHosts)
afterAll(cleanupSyntheticHosts)

describe('Cross-computer bot migration (isolated synthetic hosts)', () => {
  it('migrates bot home, structured chats/attachments, fresh handoff, items (clearing owed mail), work provenance, automations, and workspace links end-to-end', async () => {
    const srcBot = makeTestBot({
      id: 'bot-mig-1',
      name: 'Release Helper',
      folder: 'release-helper',
      folderWorkspaceId: 'fw-home-src',
      github: { ownerUserId: 'acct-shared-owner' }
    })

    const src = await createSyntheticHost({
      label: 'src',
      installationId: '10000000-0000-4000-8000-000000000001',
      computerName: 'Source MacBook',
      accountUserId: 'acct-shared-owner',
      initialBots: [srcBot],
      folders: [
        makeFolderWorkspaceFixture({
          id: 'fw-home-src',
          name: 'Release Helper',
          folderPath: ''
        }),
        makeFolderWorkspaceFixture({
          id: 'fw-unmatched-src',
          name: 'Local Scratch Folder',
          folderPath: '/tmp/scratch-local',
          botOwner: {
            installationId: '10000000-0000-4000-8000-000000000001',
            botId: srcBot.id,
            how: 'created'
          }
        })
      ],
      repos: [
        {
          id: 'repo-src',
          path: '/Users/src/widget',
          displayName: 'widget',
          badgeColor: '#6366f1',
          addedAt: 1000,
          gitRemoteIdentity: {
            canonicalKey: 'github.com/acme/widget',
            remoteName: 'origin',
            remoteUrl: 'https://github.com/acme/widget.git'
          }
        }
      ],
      worktreeMeta: {
        'repo-src::/Users/src/widget-wt': makeTestWorktreeMeta({
          displayName: 'widget-main',
          pushTarget: {
            remoteName: 'origin',
            remoteUrl: 'https://github.com/acme/widget.git',
            branchName: 'main'
          }
        })
      },
      automations: [
        makeTestAutomation('auto-explicit-tz', srcBot.id, {
          timezone: 'Europe/Berlin',
          timezoneExplicit: true,
          workspaceId: 'fw-home-src'
        }),
        makeTestAutomation('auto-repo-relink', srcBot.id, {
          timezone: 'Asia/Tokyo',
          timezoneExplicit: false,
          workspaceId: 'repo-src::/Users/src/widget-wt'
        }),
        makeTestAutomation('auto-detached-ws', srcBot.id, {
          timezone: 'America/New_York',
          timezoneExplicit: false,
          workspaceId: 'fw-unmatched-src'
        })
      ],
      automationRuns: [
        makeTestAutomationRun({
          id: 'run-done-1',
          automationId: 'auto-explicit-tz',
          status: 'completed',
          startedAt: 1200
        })
      ]
    })

    src.store.getFolderWorkspaces()[0].folderPath = join(src.botsRoot, srcBot.folder)
    const { attachmentBytes, uploadId } = await seedSourceBotData(src, srcBot)

    const dst = await createSyntheticHost({
      label: 'dst',
      installationId: '10000000-0000-4000-8000-000000000002',
      computerName: 'Destination Linux',
      accountUserId: 'acct-shared-owner',
      repos: [
        {
          id: 'repo-dst',
          path: '/home/dst/code/widget',
          displayName: 'widget',
          badgeColor: '#6366f1',
          addedAt: 1000,
          gitRemoteIdentity: {
            canonicalKey: 'github.com/acme/widget',
            remoteName: 'origin',
            remoteUrl: 'git@github.com:acme/widget.git'
          }
        }
      ],
      worktreeMeta: {
        'repo-dst::/home/dst/code/widget-wt': makeTestWorktreeMeta({
          displayName: 'widget-dest',
          pushTarget: {
            remoteName: 'origin',
            remoteUrl: 'git@github.com:acme/widget.git',
            branchName: 'main'
          }
        })
      }
    })

    const srcEp = src.endpoint({ kind: 'desktop' })
    const dstEp = dst.endpoint({ kind: 'paired-device', deviceId: 'owner-desktop-1' })

    const stageRes = await coordinateBotMoveStage({
      source: srcEp,
      destination: dstEp,
      botId: srcBot.id,
      destinationInstallationId: '10000000-0000-4000-8000-000000000002',
      destinationComputerName: 'Destination Linux'
    })
    expect(stageRes.kind).toBe('staged')
    if (stageRes.kind !== 'staged') {
      throw new Error('expected staged')
    }

    expect(src.bots.list()[0].paused).toBe(true)
    expect(src.bots.list()[0].move?.phase).toBe('paused-moving')
    expect(() => assertBotNotMoveFenced(src.bots.list()[0])).toThrow(BotMigrationFencedError)
    await expect(src.bots.update(srcBot.id, { name: 'Rename Blocked' })).rejects.toThrow(
      BotMigrationFencedError
    )

    const repoCand = stageRes.stageResult.workspaceCandidates.find(
      (c) => c.sourceWorkspaceId === 'repo-src::/Users/src/widget-wt'
    )
    expect(
      repoCand?.matchedTargets.some((t) => t.workspaceId === 'repo-dst::/home/dst/code/widget-wt')
    ).toBe(true)

    const workspaceResolutions: BotMoveWorkspaceResolutionInput[] = [
      {
        sourceWorkspaceId: 'repo-src::/Users/src/widget-wt',
        action: 'attach',
        targetWorkspaceId: 'repo-dst::/home/dst/code/widget-wt'
      },
      {
        sourceWorkspaceId: 'fw-unmatched-src',
        action: 'detach'
      }
    ]

    const confirmRes = await coordinateBotMoveConfirm({
      source: srcEp,
      destination: dstEp,
      moveId: stageRes.moveId,
      botId: srcBot.id,
      manifestDigest: stageRes.manifestDigest,
      transferToken: stageRes.transferToken,
      destinationInstallationId: '10000000-0000-4000-8000-000000000002',
      destinationComputerName: 'Destination Linux',
      workspaceResolutions
    })
    expect(confirmRes.kind).toBe('completed')

    const retiredSource = src.bots.list().find((b) => b.id === srcBot.id)!
    expect(retiredSource.paused).toBe(true)
    expect(retiredSource.move?.phase).toBe('moved')
    await expect(src.bots.update(srcBot.id, { name: 'Should fail while retired' })).rejects.toThrow(
      BotMigrationFencedError
    )

    const migrated = dst.bots.list().find((b) => b.id === srcBot.id)!
    expect(migrated).toBeDefined()
    expect(migrated.paused).toBe(false)
    expect(migrated.move?.phase).toBe('moved-here')
    expect(migrated.projectId).toBeUndefined()
    expect(migrated.skillProjects).toEqual([])
    expect(migrated.projectSecretGrants).toBeUndefined()

    const destHomeDir = join(dst.botsRoot, migrated.folder)
    expect(readFileSync(join(destHomeDir, 'SOUL.md'), 'utf8')).toContain('Release Bot')
    expect(readFileSync(join(destHomeDir, 'MEMORY.md'), 'utf8')).toContain('Production releases')
    expect(readFileSync(join(destHomeDir, 'memory', 'releases.md'), 'utf8')).toContain('v1.0.0')
    expect(
      readFileSync(join(destHomeDir, 'skills', 'release-check', 'SKILL.md'), 'utf8')
    ).toContain('Verify changelog')
    expect(readFileSync(join(destHomeDir, 'avatar.png'))).toEqual(
      readFileSync(join(src.botsRoot, srcBot.folder, 'avatar.png'))
    )
    expect(existsSync(join(destHomeDir, 'AGENTS.md'))).toBe(true)
    expect(existsSync(join(destHomeDir, 'CLAUDE.md'))).toBe(true)
    const botJson = z
      .record(z.string(), z.unknown())
      .parse(JSON.parse(readFileSync(join(destHomeDir, 'bot.json'), 'utf8')))
    expect(botJson.id).toBe(migrated.id)
    expect(botJson.name).toBe(migrated.name)
    expect(botJson.agent).toBe(migrated.agent)

    const memHist = await dst.bots.memory.history(migrated.id)
    expect(memHist.length).toBe(1)
    expect(memHist[0].change.added[0]?.line).toContain('Production releases happen Tuesdays.')
    expect(dst.lookAround.get(migrated.id).runs.length).toBe(1)

    const destHomeChat = dst.recordStore.getRecord('chat-home-1')!
    expect(destHomeChat.providerHandleChain).toEqual([])
    expect(destHomeChat.lease.claimStatus).toBe('released')
    expect(destHomeChat.lease.ownerProcess).toBeNull()
    expect(destHomeChat.providerHandoff?.reason).toBe('computer-move')
    expect(destHomeChat.providerHandoff?.movedFromComputer).toBe('Source MacBook')
    expect(destHomeChat.location.workspaceId).toBe(folderWorkspaceKey(migrated.folderWorkspaceId))

    const destSideChat = dst.recordStore.getRecord('chat-side-1')!
    expect(destSideChat.location.workspaceId).toBe('repo-dst::/home/dst/code/widget-wt')
    expect(destSideChat.location.workspaceKind).toBe('git-worktree')

    const destAttFile = join(dst.attachmentRoot, uploadId, 'report.png')
    expect(existsSync(destAttFile)).toBe(true)
    expect(readFileSync(destAttFile)).toEqual(attachmentBytes)

    const destItems = await withTestAgentSessionDatabase(dst.rootDir, (db) =>
      db
        .prepare(
          'SELECT payload_json, kind FROM journal_items WHERE session_id = ? ORDER BY sequence ASC'
        )
        .all('chat-home-1')
    )
    expect(destItems.some((r) => String(r.payload_json).includes(destAttFile))).toBe(true)
    const dividerRow = destItems.find((r) => String(r.payload_json).includes('computer-moved'))
    expect(dividerRow).toBeDefined()
    expect(String(dividerRow!.payload_json)).toContain('History moved from Source MacBook')

    const reads = journalSqlReads(
      {
        point: (request) =>
          withTestAgentSessionDatabase(dst.rootDir, (db) => readJournalSqlPoint(db, request))
      },
      'chat-home-1'
    )
    const handoffText = await buildStructuredAgentSessionProviderHandoffText(
      { reads },
      'next-turn-1',
      destHomeChat.lease.runtimeFence,
      destHomeChat.providerHandoff
    )
    expect(handoffText).toContain('moving this bot from Source MacBook')
    expect(handoffText).toContain('Check release status')
    expect(handoffText).not.toContain('History moved from Source MacBook')

    const { items: destItemsList } = await dst.botItemsRemote.list({
      botId: migrated.id,
      statuses: ['waiting'],
      limit: 20
    })
    expect(destItemsList.length).toBe(1)
    expect(destItemsList[0].title).toBe('Prepare v2 release')
    expect((await dst.botItemsRemote.owedMail(0)).mails).toEqual([])
    const destEvents = await dst.botItemsRemote.events(destItemsList[0].uid, 0, 50)
    const ownerCommentEv = destEvents.find(
      (e) => e.kind === 'commented' && e.actor.kind === 'owner'
    )
    expect(ownerCommentEv).toBeDefined()
    expect(JSON.stringify(ownerCommentEv?.data)).toContain(destAttFile)

    const workRows = await dst.botWorkRemote.exportBotMigration(migrated.id)
    expect(workRows.length).toBe(1)
    expect(workRows[0].closedAt).toBeDefined()
    expect(workRows[0].host).toBe('Source MacBook')

    expect(dst.automations.length).toBe(3)
    expect(dst.automations.every((a) => a.enabled === false)).toBe(true)
    const explicitTzAuto = dst.automations.find((a) => a.id === 'auto-explicit-tz')!
    expect(explicitTzAuto.timezone).toBe('Europe/Berlin')
    expect(explicitTzAuto.workspaceId).toBe(migrated.folderWorkspaceId)
    const defaultTzAuto = dst.automations.find((a) => a.id === 'auto-repo-relink')!
    const expectedDestTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    expect(defaultTzAuto.timezone).toBe(expectedDestTimezone)
    expect(defaultTzAuto.timezone).not.toBe('Asia/Tokyo')
    expect(defaultTzAuto.workspaceId).toBe('repo-dst::/home/dst/code/widget-wt')
    const detachedAuto = dst.automations.find((a) => a.id === 'auto-detached-ws')!
    expect(detachedAuto.workspaceId).toBeNull()
    expect(dst.automationRuns.length).toBe(1)

    const checklist = migrated.move?.checklist
    expect(checklist?.items.some((i) => i.kind === 'agent-sign-in' && i.required)).toBe(true)
    expect(checklist?.items.some((i) => i.kind === 'github-sign-in' && i.required)).toBe(true)
    expect(checklist?.items.some((i) => i.kind === 'mcp-servers' && i.required)).toBe(true)
    expect(checklist?.items.some((i) => i.kind === 'local-secrets' && i.required)).toBe(true)
    expect(checklist?.items.some((i) => i.kind === 'workspaces')).toBe(true)
    expect(checklist?.items.some((i) => i.kind === 'automations-disabled')).toBe(true)
    expect(checklist?.items.some((i) => i.kind === 'fresh-chat-sessions')).toBe(true)
    expect(checklist?.items.some((i) => i.kind === 'running-processes')).toBe(true)
    expect(checklist?.missingProjectId).toBe('proj-missing')

    await dstEp.dismissChecklist({ botId: migrated.id })
    expect(
      dst.bots.list().find((b) => b.id === migrated.id)?.move?.checklistDismissedAt
    ).toBeDefined()

    // Ordinary deletion must reject retired copies until name-confirmed deleteMovedSource runs.
    await expect(src.bots.delete({ botId: srcBot.id, deleteFolder: true })).rejects.toThrow(
      BotMigrationFencedError
    )
    await expect(
      srcEp.deleteMovedSource({ botId: srcBot.id, confirmBotName: 'Wrong Name' })
    ).rejects.toThrow()
    await srcEp.deleteMovedSource({
      botId: srcBot.id,
      confirmBotName: srcBot.name
    })
    expect(src.bots.list().find((b) => b.id === srcBot.id)).toBeUndefined()
  })

  it('recovers safely from two-phase confirm->finalize split via both Restore original and Finish move', async () => {
    const srcBot = makeTestBot({
      id: 'bot-split',
      name: 'Split Bot',
      folder: 'split-bot',
      folderWorkspaceId: 'fw-split',
      paused: false,
      chatSessionId: null
    })
    const src = await createSyntheticHost({
      label: 'split-src',
      installationId: '50000000-0000-4000-8000-000000000001',
      computerName: 'Split Source',
      accountUserId: 'acct-split',
      initialBots: [srcBot]
    })
    mkdirSync(join(src.botsRoot, srcBot.folder), { recursive: true })
    writeFileSync(join(src.botsRoot, srcBot.folder, 'SOUL.md'), '# Split Bot')

    const dst = await createSyntheticHost({
      label: 'split-dst',
      installationId: '50000000-0000-4000-8000-000000000002',
      computerName: 'Split Dest',
      accountUserId: 'acct-split'
    })
    const dstEp = dst.endpoint({ kind: 'paired-device', deviceId: 'dev-split' })

    const stagedA = await coordinateBotMoveStage({
      source: src.endpoint(),
      destination: dstEp,
      botId: srcBot.id,
      destinationInstallationId: '50000000-0000-4000-8000-000000000002',
      destinationComputerName: 'Split Dest'
    })
    if (stagedA.kind !== 'staged') {
      throw new Error('expected staged')
    }

    await expect(
      coordinateBotMoveConfirm({
        source: src.endpoint(
          { kind: 'desktop' },
          {
            intercept: (method) => {
              if (method === 'bots.move.finalize') {
                throw new Error('simulated network drop before finalize')
              }
            }
          }
        ),
        destination: dstEp,
        moveId: stagedA.moveId,
        botId: srcBot.id,
        manifestDigest: stagedA.manifestDigest,
        transferToken: stagedA.transferToken,
        destinationInstallationId: '50000000-0000-4000-8000-000000000002',
        destinationComputerName: 'Split Dest'
      })
    ).rejects.toThrow(BotMoveUncertainFinalizationError)

    expect(src.bots.list()[0].paused).toBe(true)
    expect(dst.bots.list().find((b) => b.id === srcBot.id)?.paused).toBe(true)
    expect(dst.bots.list().find((b) => b.id === srcBot.id)?.move?.phase).toBe('confirming')

    await coordinateBotMoveAbortOrRestore({
      source: src.endpoint(),
      destination: dstEp,
      moveId: stagedA.moveId,
      botId: srcBot.id
    })
    expect(dst.bots.list().length).toBe(0)
    expect(src.bots.list()[0].paused).toBe(false)
    expect(src.bots.list()[0].move).toBeUndefined()

    const stagedB = await coordinateBotMoveStage({
      source: src.endpoint(),
      destination: dstEp,
      botId: srcBot.id,
      destinationInstallationId: '50000000-0000-4000-8000-000000000002',
      destinationComputerName: 'Split Dest'
    })
    if (stagedB.kind !== 'staged') {
      throw new Error('expected staged')
    }

    await expect(
      coordinateBotMoveConfirm({
        source: src.endpoint(
          { kind: 'desktop' },
          {
            intercept: (method) => {
              if (method === 'bots.move.finalize') {
                throw new Error('simulated disconnect')
              }
            }
          }
        ),
        destination: dstEp,
        moveId: stagedB.moveId,
        botId: srcBot.id,
        manifestDigest: stagedB.manifestDigest,
        transferToken: stagedB.transferToken,
        destinationInstallationId: '50000000-0000-4000-8000-000000000002',
        destinationComputerName: 'Split Dest'
      })
    ).rejects.toThrow(BotMoveUncertainFinalizationError)

    const finished = await coordinateBotMoveFinishRecovery({
      source: src.endpoint(),
      destination: dstEp,
      moveId: stagedB.moveId
    })
    expect(finished.kind).toBe('completed')
    expect(src.bots.list()[0].move?.phase).toBe('moved')
    expect(src.bots.list()[0].paused).toBe(true)
    const activeDest = dst.bots.list().find((b) => b.id === srcBot.id)!
    expect(activeDest.move?.phase).toBe('moved-here')
    expect(activeDest.paused).toBe(false)

    // Once source retirement landed, abort/restore must stop before wiping the destination copy.
    await expect(
      coordinateBotMoveAbortOrRestore({
        source: src.endpoint(),
        destination: dstEp,
        moveId: stagedB.moveId,
        botId: srcBot.id
      })
    ).rejects.toThrow(/already finalized/i)
    expect(dst.bots.list().find((b) => b.id === srcBot.id)).toBeDefined()
  })
})
