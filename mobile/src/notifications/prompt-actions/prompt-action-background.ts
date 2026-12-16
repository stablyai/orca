import * as TaskManager from 'expo-task-manager'
import * as Notifications from 'expo-notifications'
import { subscribeMobileUiLanguage, translate } from '../../i18n/mobile-i18n'
import { DESKTOP_NOTIFICATION_CHANNEL_ID } from '../foreground-delivery/desktop-notification-channel'
import { readNativeNotificationData } from '../payload-identity/native-notification-data'
import { readOrcaPushPayload } from '../payload-identity/push-payload'
import { ensurePromptActionCategory } from './prompt-action-categories'
import { isPromptDecision } from './prompt-action-ids'
import { respondToPrompt, type PromptActionOutcome } from './prompt-action-respond'

const TASK_NAME = 'orca-prompt-action'
const handled = new Set<string>()

/** The task and the response listener can both see one tap; the first wins. */
export function claimPromptTap(identifier: string, action: string): boolean {
  const key = `${identifier}\0${action}`
  if (handled.has(key)) {
    return false
  }
  handled.add(key)
  if (handled.size > 64) {
    handled.delete(handled.values().next().value as string)
  }
  return true
}

// The in-memory claim set is safe across a headless restart: the host ledger keys on the
// operation id, so a repeated tap is a no-op there.
export async function handlePromptActionResponse(
  response: Pick<Notifications.NotificationResponse, 'actionIdentifier' | 'notification'>
): Promise<boolean> {
  const { actionIdentifier } = response
  if (!isPromptDecision(actionIdentifier)) {
    return false
  }
  const { request } = response.notification
  const payload = readOrcaPushPayload(readNativeNotificationData(request))
  if (!payload || !claimPromptTap(request.identifier, actionIdentifier)) {
    return false
  }
  const outcome = await respondToPrompt({
    payload,
    decision: actionIdentifier,
    // Stable per tap, so a retried delivery cannot answer twice.
    operationId: `notification:${request.identifier}:${actionIdentifier}`
  })
  await settleNotification(request, outcome)
  return true
}

async function settleNotification(
  request: Notifications.NotificationRequest,
  outcome: PromptActionOutcome
): Promise<void> {
  if (outcome === 'answered' || outcome === 'stale') {
    await Notifications.dismissNotificationAsync(request.identifier)
    return
  }
  // Keep the failure visible. Tapping it opens the app on the same route the alert did.
  await Notifications.scheduleNotificationAsync({
    identifier: request.identifier,
    content: {
      title: translate('notifications.promptActions.failedTitle', 'Orca could not answer'),
      body: failureBody(outcome),
      data: readNativeNotificationData(request) as Record<string, unknown>,
      sound: false
    },
    trigger: { channelId: DESKTOP_NOTIFICATION_CHANNEL_ID }
  })
}

function failureBody(outcome: PromptActionOutcome): string {
  if (outcome === 'needs-phone') {
    return translate('notifications.promptActions.needsPhone', 'Open Orca to answer this one.')
  }
  if (outcome === 'changed') {
    return translate(
      'notifications.promptActions.changed',
      'This prompt changed. Open Orca to answer.'
    )
  }
  return translate(
    'notifications.promptActions.unreachable',
    'Could not reach your computer. Open Orca to answer.'
  )
}

TaskManager.defineTask<Notifications.NotificationTaskPayload>(
  TASK_NAME,
  async ({ data, error }) => {
    if (!error && data && 'actionIdentifier' in data) {
      await handlePromptActionResponse(data)
    }
  }
)

// Register at entry: a notification action can start JS without mounting a route.
Notifications.addNotificationResponseReceivedListener((response) => {
  void handlePromptActionResponse(response).catch(() => {})
})

let languageSubscribed = false

export async function registerPromptActionTask(): Promise<void> {
  await ensurePromptActionCategory()
  if (!languageSubscribed) {
    languageSubscribed = true
    // The entry file registers before the saved language loads, so button titles are re-set once it does.
    // Android keeps the last registered category, so a headless launch still shows the last language.
    subscribeMobileUiLanguage(() => {
      void ensurePromptActionCategory().catch(() => {})
    })
  }
  if (await TaskManager.isAvailableAsync()) {
    await Notifications.registerTaskAsync(TASK_NAME)
  }
}
