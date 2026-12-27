import { shutDownSpeechSttService } from '../../speech/speech-runtime-service'
import { settleWithinMs } from './quit-teardown-deadline'

const SPEECH_QUIT_DEADLINE_MS = 2_000

/** Left to die with main, the speech process exits with its model loaded, and ggml-metal aborts (#82306). */
export async function stopSpeechBeforeExit(): Promise<void> {
  const stopped = await settleWithinMs(shutDownSpeechSttService(), SPEECH_QUIT_DEADLINE_MS)
  if (stopped.outcome !== 'settled') {
    console.warn('[speech] Speech process did not stop before exit:', stopped.outcome)
  }
}
