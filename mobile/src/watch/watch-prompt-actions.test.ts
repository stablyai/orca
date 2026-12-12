import { describe, expect, it, vi } from 'vitest'

vi.mock('expo-notifications', () => ({
  DEFAULT_ACTION_IDENTIFIER: 'expo.modules.notifications.actions.DEFAULT',
  setNotificationCategoryAsync: async () => {}
}))

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' }
}))
import { deriveHostFingerprint } from '../notifications/payload-identity/push-host-fingerprint'
import {
  readWatchPromptAction,
  watchPromptNotificationCommand,
  type WatchPromptResponseInput
} from './watch-prompt-actions'

function publicKey(byte: number): string {
  let binary = ''
  for (let index = 0; index < 32; index++) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary)
}

function response(
  data: Record<string, unknown>,
  actionIdentifier: string,
  userText?: string
): WatchPromptResponseInput {
  return {
    actionIdentifier,
    ...(userText ? { userText } : {}),
    notification: {
      request: {
        identifier: 'note-1',
        content: {
          categoryIdentifier: 'orca.prompt',
          data: {
            category: 'orca.prompt',
            prompt: {
              promptId: 'prompt-1',
              options: [
                { optionId: 'yes', role: 'approve' },
                { optionId: 'no', role: 'deny' }
              ]
            },
            ...data
          }
        }
      }
    }
  }
}

describe('watch prompt host identity', () => {
  const key = publicKey(7)
  const hosts = [{ id: 'host-real', publicKeyB64: key }]
  const fingerprint = deriveHostFingerprint(key)

  it('maps the push fingerprint to the paired host and ignores a raw hostId', () => {
    expect(fingerprint).not.toBeNull()
    expect(
      readWatchPromptAction(
        response({ hostFingerprint: fingerprint, hostId: 'spoofed', paneKey: 'pane-1' }, 'yes'),
        hosts
      )
    ).toEqual({ type: 'respond', hostId: 'host-real', promptId: 'prompt-1', optionId: 'yes' })
  })

  it('does not treat a raw hostId as the computer', () => {
    expect(readWatchPromptAction(response({ hostId: 'spoofed' }, 'yes'), hosts)).toBeNull()
  })

  it('builds a terminal reply on the resolved host', () => {
    expect(
      watchPromptNotificationCommand(
        response(
          { hostFingerprint: fingerprint, hostId: 'spoofed', paneKey: 'pane-1' },
          'reply',
          'ship it'
        ),
        hosts
      )
    ).toEqual({
      v: 1,
      id: 'notification:note-1:reply',
      type: 'send',
      sessionKey: 'host-real|term|pane-1',
      text: 'ship it'
    })
  })
})
