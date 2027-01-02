import { useCallback, useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import {
  moveFavoriteModel,
  toggleFavoriteModel
} from '#shared/agent-session/options/model-catalog/model-favorites'

const NO_FAVORITES: readonly string[] = []

/**
 * The app-wide starred models stored in GlobalSettings, with the writers every model picker
 * shares: toggling a star and a drag inside the Favorites group.
 */
export function useFavoriteModels(): {
  ids: readonly string[]
  isFavorite: (modelId: string) => boolean
  toggle: (modelId: string) => void
  move: (modelId: string, toIndex: number) => void
} {
  const ids =
    useAppStoreKey('settings', (settings) => settings?.nativeChatFavoriteModels) ?? NO_FAVORITES
  const isFavorite = useCallback((modelId: string) => ids.includes(modelId), [ids])
  const toggle = useCallback(
    (modelId: string) => {
      void appStoreActions.updateSettings({
        nativeChatFavoriteModels: toggleFavoriteModel(ids, modelId)
      })
    },
    [ids]
  )
  const move = useCallback(
    (modelId: string, toIndex: number) => {
      void appStoreActions.updateSettings({
        nativeChatFavoriteModels: moveFavoriteModel(ids, modelId, toIndex)
      })
    },
    [ids]
  )
  return useMemo(() => ({ ids, isFavorite, toggle, move }), [ids, isFavorite, toggle, move])
}
