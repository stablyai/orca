import { formatBrowserActionEffects } from '../browser/browser-format'
import { saveComputerCliScreenshot } from '../computer/computer-format'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { ListingProjection } from './listing-json'

export function printResult<TResult>(
  response: RuntimeRpcSuccess<TResult>,
  json: boolean,
  formatter: (value: TResult) => string,
  projection?: ListingProjection
): void {
  // Why: pretty output named a captured screenshot's size and dropped the image, so nothing could open it (#67862).
  const saved = saveComputerCliScreenshot(response)
  if (json) {
    const output = projection ? { ...saved, result: projection.project(saved.result) } : saved
    console.log(JSON.stringify(output, null, projection ? undefined : 2))
    return
  }
  console.log(formatter(saved.result) + formatBrowserActionEffects(saved.result))
}
