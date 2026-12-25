import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  setWorkspace,
  type WorkspaceTarget
} from '../runtime/orchestration/db/bot-groups/bot-group-workspace'
import {
  assertWorkspacePostOpen,
  resumeTicket
} from '../runtime/orchestration/db/bot-groups/bot-group-workspace-stops'
import { installWorkspaceHost, workspaceExecution } from './bot-workspace-execution'
import { finishSeatRestriction, recheckSeatRestriction } from './workspace-seat-restriction'
import { resumeWorkspace } from './bot-workspace-resume'
import { room, setup } from './bot-group-recovery.test-fixture'
import { makeTestBot } from './bot.test-fixture'
import { simulatedExits } from './workspace-stop.test-fixture'

const hostMock = vi.hoisted(() => vi.fn())
vi.mock('./hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: hostMock
}))

const hostHelpers = vi.hoisted(() => ({
  authorityOf: vi.fn(),
  checkExisting: vi.fn()
}))
vi.mock('./bot-group-workspace-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  authorityOf: (...args: unknown[]) => hostHelpers.authorityOf(...args),
  checkExisting: (...args: unknown[]) => hostHelpers.checkExisting(...args)
}))

const deliverMock = vi.hoisted(() => vi.fn())
vi.mock('./bot-group-delivery', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  deliverApprovedResume: (...args: unknown[]) => deliverMock(...args)
}))

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

it('PROPERTY: invariants hold across 16 seeded transition sequences of restrict/refuse/recheck/lift/manual-stop/resume/replay', async () => {
  const baseDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ws-state-')))
  onTestFinished(() => rmSync(baseDir, { recursive: true, force: true }))

  for (let seed = 1; seed <= 16; seed++) {
    const rand = mulberry32(seed * 7919)
    const dir = join(baseDir, `run-${seed}`)
    const dirA = join(dir, 'west', 'same')
    const dirB = join(dir, 'east', 'same')
    mkdirSync(dirA, { recursive: true })
    mkdirSync(dirB, { recursive: true })
    const db = new OrchestrationDb(join(dir, 'prop.db'))
    try {
      const bots = [makeTestBot({ id: 'Rose', folderWorkspaceId: 'Rose' })]
      const { groups } = setup({
        bots: { enabled: () => true, assertEnabled: () => {}, list: () => bots },
        getOrchestrationDb: () => db,
        getExistingOrchestrationDbForReceipts: () => db
      })
      const groupId = randomUUID()
      const rose = { botId: 'Rose', sessionId: `bot-group-member-${groupId}-Rose` }
      const group = { ...room(groupId), members: [rose] }
      groups.store.put(group)
      const serviceId = randomUUID()
      const folderA = `folder:${randomUUID()}`
      const folderB = `folder:${randomUUID()}`
      const targets = new Map([
        [folderA, dirA],
        [folderB, dirB]
      ])
      const authority = {
        serviceId,
        canExecute: () => true,
        canManage: () => true,
        allowWorker: () => true,
        botHome: () => ({ workspaceId: 'folder:Rose', agent: 'codex' }),
        resolve: (t: WorkspaceTarget) => ({
          path: targets.get(t.id)!,
          visible: true,
          local: true,
          isHome: false
        })
      }
      installWorkspaceHost(db, authority)
      hostHelpers.authorityOf.mockResolvedValue(authority)
      hostHelpers.checkExisting.mockResolvedValue(undefined)

      const exits = simulatedExits()
      const live = new Set<string>()
      const refused = new Set<string>()
      const queued = new Map<
        string,
        { state: string; body: Record<string, unknown>; messageId: string }[]
      >()
      const records = new Map<
        string,
        { provider: string; permissionMode: string; lease: { runtimeFence: number } }
      >()
      hostMock.mockResolvedValue({
        serialize: exits.serialize,
        reads: {
          workspaceStopChild: (id: string) => (live.has(id) ? exits.child(id) : undefined),
          workspaceEndedChild: () => undefined,
          hasLiveChild: (id: string) => live.has(id),
          agentStarting: () => false
        },
        hasChildWorkOpen: (id: string) => live.has(id),
        deps: {
          store: {
            getConversation: (s: string) => records.has(s),
            deletedChats: { hasSession: () => false },
            isSessionUnreadable: () => false,
            getRecord: (s: string) => records.get(s),
            requireWritableRecord: (s: string) => records.get(s)!
          }
        },
        cancel: async (
          _caller: unknown,
          { envelope }: { envelope: { sessionId: string; clientOperationId: string } }
        ) => {
          if (refused.has(envelope.sessionId)) {
            return { ok: false }
          }
          exits.observe(envelope.sessionId, envelope.clientOperationId)
          live.delete(envelope.sessionId)
          return { ok: true, value: { cancelled: true } }
        },
        conversation: async (s: string) => ({
          journal: {
            queuedMessages: {
              list: async () => [...(queued.get(s) ?? [])],
              returnStopped: async (ids: string[]) => {
                queued.set(
                  s,
                  (queued.get(s) ?? []).map((c) =>
                    ids.includes(c.messageId) ? { ...c, state: 'stopped' } : c
                  )
                )
              },
              withdraw: async () => {}
            }
          }
        })
      })

      let rev = 0
      await setWorkspace(
        groups,
        authority,
        groupId,
        { serviceId, kind: 'folder', id: folderA },
        rev++
      )
      const d41 = groups.store.append({
        id: 'D41',
        groupId,
        author: { kind: 'owner' },
        text: 'root',
        createdAt: 1,
        turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'D41Rose' }]
      })
      const sid = d41.turns[0].sessionId
      records.set(sid, { provider: 'codex', permissionMode: 'ask', lease: { runtimeFence: 1 } })
      live.add(sid)
      queued.set(sid, [{ state: 'waiting', body: {}, messageId: 'QRose' }])
      groups.store.append({
        id: 'Q42',
        groupId,
        author: { kind: 'owner' },
        text: 'queued',
        createdAt: 2,
        turns: [{ ...rose, agent: 'codex', avatar: null, botName: 'Rose', operationId: 'QRose' }]
      })

      let manualStopped = false
      let resumedCount = 0
      let restricted = false
      let pendingLock = false
      const staleApprovals: string[] = []
      let currentFolder = folderA
      deliverMock.mockImplementation(async () => {
        resumedCount++
        return true
      })

      for (let step = 0; step < 8; step++) {
        const action = Math.floor(rand() * 6)
        if (action === 0 && !restricted && !pendingLock) {
          const willRefuse = rand() < 0.5
          if (willRefuse) {
            refused.add(sid)
          }
          try {
            await setWorkspace(
              groups,
              authority,
              groupId,
              { serviceId, kind: 'folder', id: currentFolder },
              rev,
              [rose.sessionId],
              async (ticket) => {
                await finishSeatRestriction(groups, groupId, ticket)
              }
            )
            rev++
            restricted = true
            pendingLock = false
          } catch {
            rev++
            restricted = true
            pendingLock = true
          }
        } else if (action === 1 && pendingLock) {
          if (rand() < 0.7) {
            refused.delete(sid)
          }
          try {
            await recheckSeatRestriction(groups, groupId)
            pendingLock = false
          } catch {
            pendingLock = true
          }
        } else if (action === 2 && restricted && !pendingLock) {
          await setWorkspace(
            groups,
            authority,
            groupId,
            { serviceId, kind: 'folder', id: currentFolder },
            rev++,
            []
          )
          restricted = false
        } else if (action === 3 && !manualStopped && rand() < 0.35) {
          manualStopped = true
          groups.store.put({
            ...group,
            members: [{ ...rose, stoppedThroughSequence: d41.sequence }]
          })
        } else if (action === 4) {
          try {
            const offer = await resumeWorkspace(groups, {
              groupId,
              rootId: 'D41',
              operationId: 'D41Rose'
            })
            if (offer.approval) {
              staleApprovals.push(offer.approval)
              if (rand() < 0.6) {
                await resumeWorkspace(groups, {
                  groupId,
                  rootId: 'D41',
                  operationId: 'D41Rose',
                  approval: offer.approval
                })
              }
            }
          } catch {
            /* expected when disallowed */
          }
        } else if (action === 5 && !pendingLock) {
          currentFolder = currentFolder === folderA ? folderB : folderA
          await setWorkspace(
            groups,
            authority,
            groupId,
            { serviceId, kind: 'folder', id: currentFolder },
            rev++,
            restricted ? [rose.sessionId] : []
          )
        }

        // Universal Invariants asserted after EVERY single transition:
        // INV-A: Original root resumes AT MOST ONCE
        expect(resumedCount).toBeLessThanOrEqual(1)
        // INV-B: Manual stop permanently blocks new resumeTicket
        if (manualStopped) {
          expect(resumeTicket(db, sid, 'D41Rose')).toBeUndefined()
        }
        // INV-C: Pending lock always blocks post open
        if (pendingLock) {
          expect(() =>
            assertWorkspacePostOpen(db, [{ botId: 'Rose' }], groupId, groupId, true)
          ).toThrow()
        }
        // INV-D: Once revoked, old session sid is NEVER re-authorized
        if (db.db.prepare('SELECT 1 FROM bot_workspace_revocations WHERE session_id=?').get(sid)) {
          expect(() => workspaceExecution(db, sid)).toThrow()
        }
        // INV-E: If restriction unlocked (pending=0), zero waiting queued cards remain for sid
        if (
          db.db
            .prepare(
              'SELECT 1 FROM bot_workspace_restrictions WHERE group_id=? AND bot_id=? AND pending=0'
            )
            .get(groupId, 'Rose')
        ) {
          const waiting = (queued.get(sid) ?? []).filter((c) => c.state === 'waiting')
          expect(waiting).toEqual([])
        }
      }

      // Replay all collected approvals after sequence completes: if already resumed or restricted/manual-stopped, must not increment resumedCount past 1
      for (const oldApp of staleApprovals) {
        await resumeWorkspace(groups, {
          groupId,
          rootId: 'D41',
          operationId: 'D41Rose',
          approval: oldApp
        }).catch(() => undefined)
      }
      expect(resumedCount).toBeLessThanOrEqual(1)
    } finally {
      db.close()
    }
  }
})
