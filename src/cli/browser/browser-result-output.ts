import type {
  RuntimeRpcFailure,
  RuntimeRpcSuccess
} from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { printResult } from '../output/command-result-output'
import { formatBrowserActionEffects } from './browser-format'
import { browserTextForTerminal, escapeControlsIfJson } from './browser-text-for-terminal'

/** Keep terminal formatting out of the structured result. */
export function printBrowserResult<TResult>(
  response: RuntimeRpcSuccess<TResult>,
  json: boolean,
  formatter: (value: TResult) => string,
  failure?: RuntimeRpcFailure['error']
): void {
  printResult(
    response,
    json,
    (value) =>
      browserTextForTerminal(
        escapeControlsIfJson(formatter(value)) + formatBrowserActionEffects(value)
      ),
    failure
  )
}
