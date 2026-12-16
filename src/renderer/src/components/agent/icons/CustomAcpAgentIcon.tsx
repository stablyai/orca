import { useState } from 'react'
import { Plug } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { customAcpAgentIconSrc } from '../../../../../shared/agent-launch/catalog/custom-acp-agent-icon'

/** The Custom ACP agent's chosen image, or a plug when none is set or it fails to load. */
export function CustomAcpAgentIcon({
  size,
  className
}: {
  size: number
  className?: string
}): React.JSX.Element {
  const src = useAppStoreKey('settings', customAcpAgentIconSrc)
  const [failed, setFailed] = useState<string | null>(null)
  if (!src || failed === src) {
    return <Plug size={size} className={cn('text-muted-foreground', className)} aria-hidden />
  }
  return (
    <img
      src={src}
      width={size}
      height={size}
      className={cn('object-contain', className)}
      alt=""
      aria-hidden
      style={{ borderRadius: 2 }}
      onError={() => setFailed(src)}
    />
  )
}
