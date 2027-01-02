import { useEffect } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'

async function deletePrompts(profileId: string): Promise<void> {
  try {
    const { deleteHiddenPrompts } = await import('./prompt-history')
    await deleteHiddenPrompts(profileId)
  } catch (error) {
    console.warn('[prompt-history] opt-out failed', error)
  }
}

/** Mounted with the app: the settings file can turn history off while no start page is open. */
export function usePromptHistoryOptOut(): void {
  const profileId = useAppStoreKey('activeOrcaProfileId')
  const off = useAppStoreKey('settings', (settings) => settings?.nativeChatPromptHistory === false)
  useEffect(() => {
    if (off && profileId) {
      void deletePrompts(profileId)
    }
  }, [off, profileId])
}
