import { assertMacOSProviderCapability } from './macos-native-provider-contract'
import { MacOSNativeProviderClient } from './macos-native-provider-client'
import { sendMacOSProviderStop } from './macos-native-provider-stop'
import { RuntimeClientError } from '../runtime-client-error'

/** The macOS helper client plus step batches, which older helpers lack. */
export class MacOSNativeBatchProviderClient extends MacOSNativeProviderClient {
  async runSteps(params: unknown, onEvent?: (event: unknown) => void): Promise<unknown> {
    if (!assertMacOSProviderCapability(await this.capabilities(), 'batch', 'runSteps')) {
      throw new RuntimeClientError(
        'unsupported_capability',
        'This Orca Computer Use helper cannot run step batches; rebuild or update it'
      )
    }
    // One batch runs at a time on this connection, so one listener is enough.
    this.onNativeEvent = onEvent ?? null
    try {
      return await this.send('runSteps', params)
    } finally {
      this.onNativeEvent = null
    }
  }

  /** Never starts the helper: with none running there is nothing to stop. */
  async cancelRun(runId: string | undefined): Promise<boolean> {
    if (!this.socket || this.socket.destroyed || !this.socketPath) {
      return false
    }
    return await sendMacOSProviderStop(this.socketPath, this.socketToken, runId)
  }
}
