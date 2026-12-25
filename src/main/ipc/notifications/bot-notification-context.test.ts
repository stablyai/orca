import { describe, expect, it } from 'vitest'
import { chatPaneKey } from '../../../shared/agent-session/view/chat-pane-address'
import { createBotLookupIndex } from '../../../shared/bots/bot-lookup-index'
import type { Bot } from '../../../shared/bot-types'
import type { NotificationDispatchRequest } from '../../../shared/notifications/notification-settings-types'
import { composeWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import {
  automationLabelForNotification,
  botForDesktopNotification
} from './bot-notification-context'
import { buildBotNotificationOptions } from './notification-options'

const sessionId = '11111111-aaaa-bbbb-cccc-000000000001'
const paneKey = chatPaneKey(sessionId)

describe('Bot desktop notification privacy', () => {
  it('uses the approved automation label from the exact chat and omits private notification data', () => {
    const request: NotificationDispatchRequest = {
      source: 'agent-task-complete',
      surface: 'agent-session',
      agentState: 'done',
      paneKey,
      terminalTitle: 'Morning briefing',
      worktreeLabel: '/fictional/private/project',
      agentLastAssistantMessage: 'A fictional private reply',
      agentPrompt: 'A fictional private prompt'
    }
    const task = automationLabelForNotification(request, [
      { chatSessionId: sessionId, title: 'Morning briefing' }
    ])
    expect(buildBotNotificationOptions(request, 'Paper Bot', task)).toEqual({
      title: 'Paper Bot - Morning briefing',
      body: 'finished'
    })
    const unverifiedTask = automationLabelForNotification(request, [
      { chatSessionId: '22222222-aaaa-bbbb-cccc-000000000002', title: 'Morning briefing' }
    ])
    expect(buildBotNotificationOptions(request, 'Paper Bot', unverifiedTask)).toEqual({
      title: 'Paper Bot - finished',
      body: ''
    })
    expect(
      automationLabelForNotification({ paneKey, terminalTitle: '/fictional/private/project' }, [
        { chatSessionId: sessionId, title: '/fictional/private/project' }
      ])
    ).toBeUndefined()
  })

  it('will not borrow a local Bot profile for a remote workspace with the same ID', () => {
    const profile = { id: 'paper', name: 'Paper Bot', folderWorkspaceId: 'paper-home' } as Bot
    const lookup = createBotLookupIndex(() => [profile])
    const request: NotificationDispatchRequest = {
      source: 'agent-task-complete',
      surface: 'agent-session',
      paneKey
    }
    expect(
      botForDesktopNotification(
        request,
        () => composeWorktreeHostIdentity('local', 'folder:paper-home'),
        lookup
      )
    ).toBe(profile)
    expect(
      botForDesktopNotification(
        request,
        () => composeWorktreeHostIdentity('ssh:lab', 'folder:paper-home'),
        lookup
      )
    ).toBeNull()
  })
})
