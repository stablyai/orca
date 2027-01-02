import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { printResult } from '../output/command-result-output'
import { formatBrowserActionEffects } from './browser-format'
import { browserTextForTerminal, escapeControlsIfJson } from './browser-text-for-terminal'

/** How every browser command prints its reply. `--json` stays as the host sent it. */
export function printBrowserResult<TResult>(
  response: RuntimeRpcSuccess<TResult>,
  json: boolean,
  formatter: (value: TResult) => string
): void {
  printResult(response, json, (value) =>
    browserTextForTerminal(
      escapeControlsIfJson(formatter(value)) + formatBrowserActionEffects(value)
    )
  )
}
