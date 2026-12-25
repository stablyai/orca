import type { GrokSpeechProvider } from '../../shared/speech/speech-types'
import { postCloudTranscription } from './cloud-transcription-request'
import { grokTranscriptionTarget } from './cloud-transcription-target'
import {
  resolveGrokSpeechProviderInput,
  saveGrokSpeechProvider
} from './grok-speech-provider-store'
import { grokFailureMessage, isRejectedGrokKey } from './grok-transcription-client'
import { assertTeamAllowsCloudVoice } from './voice-team-policy'

const KEY_CHECK_TIMEOUT_MS = 10_000

/** Refuses a key or model xAI rejects; offline or other failures still save, as for OpenAI. */
export async function saveVerifiedGrokSpeechProvider(input: GrokSpeechProvider): Promise<void> {
  assertTeamAllowsCloudVoice()
  const provider = await resolveGrokSpeechProviderInput(input)
  const target = grokTranscriptionTarget(provider)
  // Without audio xAI refuses the request before transcribing anything.
  const form = new FormData()
  form.append('model', target.model)
  let status: number
  let body: string
  try {
    const response = await postCloudTranscription(
      target.url,
      target.apiKey,
      form,
      AbortSignal.timeout(KEY_CHECK_TIMEOUT_MS)
    )
    status = response.status
    body = await response.text()
  } catch {
    // Offline still saves; the team's rule does not.
    assertTeamAllowsCloudVoice()
    return saveGrokSpeechProvider(provider)
  }
  if (isRejectedGrokKey(status, body) || status === 403 || status === 404) {
    throw new Error(grokFailureMessage(target, status, body))
  }
  await saveGrokSpeechProvider(provider)
}
