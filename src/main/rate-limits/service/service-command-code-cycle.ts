import { RateLimitServiceFullCyclePreparation } from './service-full-cycle-preparation'
import {
  EMPTY_COMMAND_CODE_KEY_RESULT,
  startCommandCodeUsageFetch
} from './service-command-code-fetch'
import { settleSiblingProviderResult } from './service-sibling-provider-result'

/**
 * Command Code cycle lives above the full-cycle application so that file stays inside its
 * line budget; both are mixed into the one service class.
 */
export abstract class RateLimitServiceCommandCodeCycle extends RateLimitServiceFullCyclePreparation {
  // Runs beside the sibling cycle so a slow key read or fetch never delays other providers.
  protected async runCommandCodeCycle(signal: AbortSignal): Promise<void> {
    const providerSignal = this.providerUsageAbortSignal('command-code')
    const blocked = providerSignal.aborted || !this.isProviderUsageEnabled('command-code')
    const generationAtStart = this.commandCodeFetchGeneration
    const keyResult = blocked
      ? EMPTY_COMMAND_CODE_KEY_RESULT
      : await this.resolveCommandCodeApiKey()
    // A key change mid-read queued its own refresh; this read may hold the old key.
    if (
      signal.aborted ||
      blocked ||
      providerSignal.aborted ||
      !this.isProviderUsageEnabled('command-code') ||
      generationAtStart !== this.commandCodeFetchGeneration
    ) {
      return
    }
    const previous = this.state.commandCode
    const { changed, generation } = this.advanceCommandCodeGeneration(keyResult)
    this.updateState({
      ...this.state,
      commandCode: this.withFetchingStatus(changed ? null : previous, 'command-code')
    })
    const settled = await startCommandCodeUsageFetch({
      keyResult,
      signal: AbortSignal.any([signal, providerSignal])
    })
    if (
      signal.aborted ||
      providerSignal.aborted ||
      !this.isProviderUsageEnabled('command-code') ||
      generation !== this.commandCodeFetchGeneration
    ) {
      return
    }
    const commandCode = settleSiblingProviderResult('command-code', settled)
    this.trackActiveFailureStreak('command-code', commandCode)
    this.updateState({
      ...this.state,
      commandCode: changed ? commandCode : this.applyStalePolicy(commandCode, previous)
    })
  }
}
