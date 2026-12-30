import type { GrokSpeechProvider } from '#shared/speech/speech-types'
import { grokTranscriptionTarget } from './cloud-transcription-target'
import {
  resolveGrokSpeechProviderInput,
  saveGrokSpeechProvider
} from './grok-speech-provider-store'
import { grokFailureMessage, isRejectedGrokKey, postToGrok } from './grok-transcription-client'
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
  let response: Response | null = null
  try {
    response = await postToGrok(target, form, AbortSignal.timeout(KEY_CHECK_TIMEOUT_MS))
  } catch {
    // Offline still saves.
  }
  if (response) {
    const { status } = response
    // A refusal stands even when its body is cut off.
    const body = await response.text().catch(() => '')
    if (isRejectedGrokKey(status, body) || status === 403 || status === 404) {
      throw new Error(grokFailureMessage(target, status, body))
    }
  }
  // The team can turn cloud voice off during the check.
  assertTeamAllowsCloudVoice()
  await saveGrokSpeechProvider(provider)
}
