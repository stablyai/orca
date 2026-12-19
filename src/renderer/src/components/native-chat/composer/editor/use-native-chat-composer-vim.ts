import { useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ComposerVimMode } from './native-chat-composer-vim'

export function useNativeChatComposerVim(scope: string | undefined) {
  const enabled = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatComposerKeybindings === 'vim'
  )
  const activeScope = enabled ? scope : undefined
  const [previous, setPrevious] = useState(activeScope)
  const [mode, setMode] = useState<ComposerVimMode>('INSERT')
  if (activeScope !== previous) {
    setPrevious(activeScope)
    setMode('INSERT')
  }
  return activeScope === undefined ? undefined : { mode, setMode }
}
