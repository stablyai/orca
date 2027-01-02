import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '#shared/window-ownership/window-claims'
import {
  OWNERSHIP_NOTES_SEND_TARGETS_REQUEST_CHANNEL,
  OWNERSHIP_SEND_NOTES_TO_AGENT_REQUEST_CHANNEL,
  parseOwnershipNotesSendTargetsReply,
  parseOwnershipSendNotesToAgentInput,
  parseOwnershipSendNotesToAgentReply,
  type OwnershipNotesSendTargetsQuery,
  type OwnershipSendNotesSettledNotice,
  type OwnershipSendNotesToAgentRequest,
  type WindowLocalNotesSendTarget
} from '#shared/window-ownership/window-ownership-notes-send'
import {
  createWorkspaceNotesSendRouter,
  type WorkspaceNotesSendTargetWindow
} from './workspace-notes-send-router'

const HOST = LOCAL_EXECUTION_HOST_ID
const WS_KEY = 'repo-a::/ws/one'
const WS_ID = workspaceIdentityOf(HOST, WS_KEY)

type FakeWindow = {
  readonly windowKey: string
  readonly webContentsId: number
  readonly emitter: EventEmitter
  destroyed: boolean
  onTargetsQuery?: (query: OwnershipNotesSendTargetsQuery) => void
  onSendNotes?: (request: OwnershipSendNotesToAgentRequest) => void
  readonly handle: WorkspaceNotesSendTargetWindow
}

function isTargetsQuery(
  channel: string,
  payload: unknown
): payload is OwnershipNotesSendTargetsQuery {
  return (
    channel === OWNERSHIP_NOTES_SEND_TARGETS_REQUEST_CHANNEL &&
    typeof payload === 'object' &&
    payload !== null &&
    'requestId' in payload &&
    'workspace' in payload
  )
}

function isSendNotesRequest(
  channel: string,
  payload: unknown
): payload is OwnershipSendNotesToAgentRequest {
  return (
    channel === OWNERSHIP_SEND_NOTES_TO_AGENT_REQUEST_CHANNEL &&
    typeof payload === 'object' &&
    payload !== null &&
    'requestId' in payload &&
    'prompt' in payload
  )
}

function makeFakeWindow(windowKey: string, webContentsId: number): FakeWindow {
  const emitter = new EventEmitter()
  const record: FakeWindow = {
    windowKey,
    webContentsId,
    emitter,
    destroyed: false,
    handle: {
      webContentsId,
      isDestroyed: () => record.destroyed,
      send: (channel, payload) => {
        if (isTargetsQuery(channel, payload)) {
          record.onTargetsQuery?.(payload)
        } else if (isSendNotesRequest(channel, payload)) {
          record.onSendNotes?.(payload)
        }
      },
      onceGone: (listener) => {
        emitter.once('gone', listener)
        return () => emitter.off('gone', listener)
      }
    }
  }
  return record
}

const SAMPLE_TARGET: WindowLocalNotesSendTarget = {
  paneKey: 'chat:sess-1',
  tabId: 'tab-chat-1',
  messageTarget: { kind: 'structured-session', sessionId: 'sess-1' },
  agentType: 'claude',
  tabTitle: 'Fix login',
  name: 'Fix login',
  dotState: 'idle',
  timestampMs: 1_000,
  status: 'eligible'
}

describe('createWorkspaceNotesSendRouter', () => {
  it('lists sibling windows targets, ignores spoofed replies, and forwards note sends to the target window', async () => {
    const main = makeFakeWindow(MAIN_WINDOW_KEY, 1)
    const tabBrowser = makeFakeWindow('tab-browser', 2)
    const tabAgent = makeFakeWindow('tab-agent', 3)
    const windows = new Map([
      [main.windowKey, main],
      [tabBrowser.windowKey, tabBrowser],
      [tabAgent.windowKey, tabAgent]
    ])
    const snapshot: WindowOwnershipSnapshot = {
      claims: [],
      ownerByWorkspace: { [WS_ID]: MAIN_WINDOW_KEY },
      splitByWorkspace: {
        [WS_ID]: [
          { windowKey: 'tab-browser', tabIds: ['tab-b'] },
          { windowKey: 'tab-agent', tabIds: ['tab-t'] }
        ]
      }
    }
    const router = createWorkspaceNotesSendRouter({
      ownerOf: () => MAIN_WINDOW_KEY,
      claimsSnapshot: () => snapshot,
      resolveWindow: (key) => windows.get(key)?.handle ?? null,
      targetsTimeoutMs: 500,
      sendTimeoutMs: 500
    })

    main.onTargetsQuery = (query) => {
      // A spoofed reply from another webContentsId must be ignored.
      router.handleTargetsReply(999, { requestId: query.requestId, targets: [] })
      router.handleTargetsReply(main.webContentsId, {
        requestId: query.requestId,
        targets: [SAMPLE_TARGET]
      })
    }
    main.onSendNotes = (request) => {
      router.handleSendReply(main.webContentsId, {
        requestId: request.requestId,
        result: { status: 'sent' }
      })
    }
    tabAgent.onTargetsQuery = (query) => {
      router.handleTargetsReply(tabAgent.webContentsId, {
        requestId: query.requestId,
        targets: [
          {
            ...SAMPLE_TARGET,
            paneKey: 'tab-t:leaf-1',
            tabId: 'tab-t',
            messageTarget: { kind: 'terminal', tabId: 'tab-t', leafId: 'leaf-1' },
            name: 'Codex TUI'
          }
        ]
      })
    }

    const targets = await router.listTargets('tab-browser', { hostId: HOST, workspaceKey: WS_KEY })
    expect(targets).toEqual([
      { ...SAMPLE_TARGET, windowKey: MAIN_WINDOW_KEY },
      {
        ...SAMPLE_TARGET,
        windowKey: 'tab-agent',
        paneKey: 'tab-t:leaf-1',
        tabId: 'tab-t',
        messageTarget: { kind: 'terminal', tabId: 'tab-t', leafId: 'leaf-1' },
        name: 'Codex TUI'
      }
    ])

    const sent = await router.sendNotes('tab-browser', {
      windowKey: MAIN_WINDOW_KEY,
      workspace: { hostId: HOST, workspaceKey: WS_KEY },
      paneKey: SAMPLE_TARGET.paneKey,
      target: SAMPLE_TARGET.messageTarget,
      prompt: 'Fix the header spacing'
    })
    expect(sent).toEqual({ status: 'sent' })

    // If a sibling tab window closes before send, fall back to the workspace owner (main).
    tabAgent.destroyed = true
    const fallback = await router.sendNotes('tab-browser', {
      windowKey: 'tab-agent',
      workspace: { hostId: HOST, workspaceKey: WS_KEY },
      paneKey: SAMPLE_TARGET.paneKey,
      target: SAMPLE_TARGET.messageTarget,
      prompt: 'Fallback send'
    })
    expect(fallback).toEqual({ status: 'sent' })

    router.dispose()
  })

  it('notifies the asking window when a timed-out send settles late and parses all agent dot states', async () => {
    expect(
      parseOwnershipNotesSendTargetsReply({
        requestId: 'req-1',
        targets: [
          { ...SAMPLE_TARGET, dotState: 'unconfirmed' },
          { ...SAMPLE_TARGET, paneKey: 'chat:sess-2', dotState: 'permission' }
        ]
      })?.targets.map((entry) => entry.dotState)
    ).toEqual(['unconfirmed', 'permission'])

    // Dropping either would delete the notes while their screenshots never arrived.
    const withScreenshots = {
      windowKey: MAIN_WINDOW_KEY,
      workspace: { hostId: HOST, workspaceKey: WS_KEY },
      paneKey: SAMPLE_TARGET.paneKey,
      target: SAMPLE_TARGET.messageTarget,
      prompt: 'Fix the header spacing',
      imagePaths: ['/tmp/shot.png'],
      sourceHostId: HOST
    }
    expect(parseOwnershipSendNotesToAgentInput(withScreenshots)).toEqual(withScreenshots)
    const partial = { requestId: 'req-2', result: { status: 'sent-without-all-images' } }
    expect(parseOwnershipSendNotesToAgentReply(partial)).toEqual(partial)

    const main = makeFakeWindow(MAIN_WINDOW_KEY, 1)
    const tabBrowser = makeFakeWindow('tab-browser', 2)
    const windows = new Map([
      [main.windowKey, main],
      [tabBrowser.windowKey, tabBrowser]
    ])
    const snapshot: WindowOwnershipSnapshot = {
      claims: [],
      ownerByWorkspace: { [WS_ID]: MAIN_WINDOW_KEY },
      splitByWorkspace: {
        [WS_ID]: [{ windowKey: 'tab-browser', tabIds: ['tab-b'] }]
      }
    }
    const lateNotices: { askingWindowKey: string; notice: OwnershipSendNotesSettledNotice }[] = []
    const router = createWorkspaceNotesSendRouter({
      ownerOf: () => MAIN_WINDOW_KEY,
      claimsSnapshot: () => snapshot,
      resolveWindow: (key) => windows.get(key)?.handle ?? null,
      notifyLateSendSettled: (askingWindowKey, notice) => {
        lateNotices.push({ askingWindowKey, notice })
      },
      sendTimeoutMs: 15,
      lateSendGraceMs: 500
    })

    let capturedRequestId = ''
    main.onSendNotes = (request) => {
      capturedRequestId = request.requestId
    }

    const timedOut = await router.sendNotes('tab-browser', {
      windowKey: MAIN_WINDOW_KEY,
      workspace: { hostId: HOST, workspaceKey: WS_KEY },
      paneKey: SAMPLE_TARGET.paneKey,
      target: SAMPLE_TARGET.messageTarget,
      prompt: 'Slow structured chat send'
    })
    expect(timedOut).toEqual({
      status: 'unconfirmed',
      code: 'cross-window-send-timeout',
      deliveryId: capturedRequestId
    })

    // Spoofed late reply is ignored; authentic late reply notifies the asking window.
    router.handleSendReply(999, { requestId: capturedRequestId, result: { status: 'sent' } })
    expect(lateNotices).toEqual([])
    router.handleSendReply(main.webContentsId, {
      requestId: capturedRequestId,
      result: { status: 'sent' }
    })
    expect(lateNotices).toEqual([
      {
        askingWindowKey: 'tab-browser',
        notice: { deliveryId: capturedRequestId, result: { status: 'sent' } }
      }
    ])
    router.dispose()
  })
})
