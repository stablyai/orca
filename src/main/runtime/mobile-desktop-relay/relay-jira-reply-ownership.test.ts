import { expect, it } from 'vitest'
import { PAIRING_OFFER_VERSION } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { RelayLink } from './mobile-desktop-relay-link'
import { commitJiraRelayTarget } from './relay-jira-setup'
import { RelayedPhoneReplies } from './relayed-phone-replies'

it('drops premature and duplicate replies and strips executor delivery evidence', async () => {
  const replies = new RelayedPhoneReplies(() => 1)
  const executorId = 'relay:jira:fake-executor'
  const premature = JSON.stringify({ id: executorId, ok: true, result: { ok: true } })
  const frame = JSON.stringify({
    id: executorId,
    ok: false,
    error: { code: 'fake_failure', data: { jiraSetup: 'not-dispatched' } }
  })
  let accepted = false
  const answer = replies.request(
    executorId,
    () => {
      expect(replies.text(premature)).toBeNull()
      accepted = true
      return true
    },
    1_000,
    undefined,
    () => accepted
  )
  expect(replies.text(frame)).toBeNull()
  await expect(answer).resolves.toEqual({
    id: executorId,
    ok: false,
    error: { code: 'fake_failure', data: {} }
  })
  expect(replies.text(frame)).toBeNull()
  expect(
    replies.text(JSON.stringify({ id: 'unregistered-phone-id', ok: true, result: { ok: true } }))
  ).toBeNull()
})

it('classifies a re-entrant socket close during credential send exactly once', async () => {
  const source = { runtimeId: 'fake-remote-runtime', sourceId: 'fake-remote-installation' }
  let retires = 0
  let sends = 0
  const link = new RelayLink(
    'fake-environment',
    {
      connectionId: 'fake-phone-connection',
      deviceId: 'fake-phone',
      deviceToken: '',
      clientCapabilities: () => [],
      reply: () => {},
      sendBinary: () => {}
    },
    () => 1,
    async (opening) => ({
      host: {
        environmentId: 'fake-environment',
        fence: 'fake-fence',
        pairingRevision: 1,
        pairing: {
          v: PAIRING_OFFER_VERSION,
          endpoint: 'ws://fake.invalid',
          deviceToken: '',
          publicKeyB64: ''
        }
      },
      hostToken: '',
      socket: {
        send: () => {
          throw new Error('The credential cannot use the ordinary queue')
        },
        sendBinary: () => false,
        close: () => {},
        sendImmediate: (_frame, admit) => {
          if (!admit()) {
            return 'refused'
          }
          sends++
          opening.abortController.abort()
          return 'unknown'
        }
      }
    })
  )
  await link.opened
  const response = await commitJiraRelayTarget(
    { link, source, pairingRevision: 1, label: 'Fake server' },
    {
      id: 'fake-request',
      authToken: '',
      method: 'jira.connect',
      params: { siteUrl: 'https://fake.invalid', apiToken: 'fixture text' }
    },
    () => true,
    () => {
      retires++
    }
  )
  expect(response).toBe('unknown')
  expect({ sends, retires }).toEqual({ sends: 1, retires: 1 })
})
