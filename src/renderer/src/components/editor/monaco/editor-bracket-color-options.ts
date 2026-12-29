import { useAppStoreKey } from '@/store/use-app-store-keys'

// Standalone Monaco ignores `bracketPairColorization: { enabled }`; only this key works, and it applies to every model.
type BracketColorOptions = { 'bracketPairColorization.enabled': boolean }
const enabled: BracketColorOptions = { 'bracketPairColorization.enabled': true }
const disabled: BracketColorOptions = { 'bracketPairColorization.enabled': false }

export function useEditorBracketColorOptions(): BracketColorOptions {
  const colored = useAppStoreKey('settings', (s) => s?.editorBracketPairColors !== false)
  return colored ? enabled : disabled
}
