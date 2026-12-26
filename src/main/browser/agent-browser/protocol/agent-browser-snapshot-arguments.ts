import type { BrowserSnapshotOptions } from '../../../../shared/rpc-contract/browser/browser-observation-params'
import { assertAgentBrowserOperands } from './agent-browser-operands'

export function agentBrowserSnapshotArgs(options: BrowserSnapshotOptions): string[] {
  assertAgentBrowserOperands('Snapshot selector', [options.selector])
  const args = ['snapshot']
  if (options.interactive) {
    args.push('-i')
  }
  if (options.compact) {
    args.push('-c')
  }
  if (options.depth !== undefined) {
    args.push('-d', String(options.depth))
  }
  if (options.selector) {
    args.push('-s', options.selector)
  }
  if (options.urls) {
    args.push('-u')
  }
  if (options.delta) {
    args.push('--delta')
  }
  if (options.full) {
    args.push('--full')
  }
  return args
}
