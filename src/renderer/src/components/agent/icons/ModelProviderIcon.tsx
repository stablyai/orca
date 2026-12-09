import { useEffect, useState } from 'react'
import { AGENT_FAVICON_ASSETS } from './agent-favicon-assets'
import type {
  LocalModelProviderIconId,
  LocalModelProviderIcons
} from '../../../../../shared/native-chat/input/session-options/model-provider-icons'

let localIcons: Promise<LocalModelProviderIcons> | undefined

function useModelProviderIconUrl(
  providerId: LocalModelProviderIconId | 'qoder' | undefined
): string | undefined {
  const [icons, setIcons] = useState<LocalModelProviderIcons>({})
  const needsLocalIcon = providerId !== undefined && providerId !== 'qoder'
  useEffect(() => {
    if (!needsLocalIcon) {
      return
    }
    localIcons ??=
      window.api.appIcon?.readModelProviders?.().catch(() => ({})) ?? Promise.resolve({})
    let active = true
    void localIcons.then((result) => {
      if (active) {
        setIcons(result)
      }
    })
    return () => {
      active = false
    }
  }, [needsLocalIcon])
  if (providerId === 'qoder') {
    return AGENT_FAVICON_ASSETS.qoder
  }
  return providerId ? icons[providerId] : undefined
}

export function ModelProviderIcon({
  providerId,
  fallback = null
}: {
  providerId?: LocalModelProviderIconId | 'qoder'
  fallback?: React.JSX.Element | null
}): React.JSX.Element | null {
  const src = useModelProviderIconUrl(providerId)
  return src ? <img src={src} alt="" className="size-3.5 shrink-0 object-contain" /> : fallback
}
