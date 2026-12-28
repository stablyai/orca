import { saveComputerCliScreenshot } from '../computer/computer-format'
import type {
  RuntimeRpcFailure,
  RuntimeRpcSuccess
} from '#shared/remote-runtime/rpc/runtime-rpc-envelope'

export function printResult<TResult>(
  response: RuntimeRpcSuccess<TResult>,
  json: boolean,
  formatter: (value: TResult) => string,
  failure?: RuntimeRpcFailure['error']
): void {
  // Why: pretty output named a captured screenshot's size and dropped the image, so nothing could open it (#67862).
  const saved = saveComputerCliScreenshot(response)
  // The host can answer successfully even when the requested action failed.
  if (failure) {
    process.exitCode = 1
  }
  if (json) {
    const output = failure ? { ...saved, ok: false, error: failure } : saved
    console.log(JSON.stringify(output, null, 2))
    return
  }
  console.log(formatter(saved.result))
}
