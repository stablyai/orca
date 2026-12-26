import type * as OnigurumaModule from 'vscode-oniguruma'
import onigurumaWasmUrl from 'vscode-oniguruma/release/onig.wasm?url'
import { memoizeSuccessfulLoad } from '#shared/concurrency/memoize-successful-load'

export type Oniguruma = typeof OnigurumaModule

/** The renderer's one Oniguruma WASM instance, shared by every TextMate tokenizer. */
export const loadOniguruma = memoizeSuccessfulLoad(async (): Promise<Oniguruma> => {
  const oniguruma = await import('vscode-oniguruma')
  const response = await fetch(onigurumaWasmUrl)
  if (!response.ok) {
    throw new Error(`Failed to load TextMate regex engine from ${onigurumaWasmUrl}`)
  }
  await oniguruma.loadWASM(response)
  return oniguruma
})
