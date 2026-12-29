import type { ListingProjection } from './listing-projection'
import { saveComputerCliScreenshot } from '../computer/computer-format'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'

export function printResult<TResult>(
  response: RuntimeRpcSuccess<TResult>,
  json: boolean,
  formatter: (value: TResult) => string,
  projectRows?: ListingProjection
): void {
  // Why: pretty output named a captured screenshot's size and dropped the image, so nothing could open it (#67862).
  const saved = saveComputerCliScreenshot(response)
  if (json) {
    const output = projectRows ? { ...saved, result: projectRows(saved.result) } : saved
    console.log(JSON.stringify(output, null, 2))
    return
  }
  console.log(formatter(saved.result))
}
