import { formatBrowserActionEffects } from '../browser/browser-format'
import { saveComputerCliScreenshot } from '../computer/computer-format'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'

export function printResult<TResult>(
  response: RuntimeRpcSuccess<TResult>,
  json: boolean,
  formatter: (value: TResult) => string,
  jsonReplacer?: (key: string, value: unknown) => unknown
): void {
  // Why: pretty output named a captured screenshot's size and dropped the image, so nothing could open it (#67862).
  const saved = saveComputerCliScreenshot(response)
  if (json) {
    // Agents pay per byte of --json output; people can pipe it through `jq .` to read it.
    console.log(JSON.stringify(saved, jsonReplacer))
    return
  }
  console.log(formatter(saved.result) + formatBrowserActionEffects(saved.result))
}
