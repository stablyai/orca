import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { readBotGroupsForOpen } from '@/lib/bot-group-list'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

export function BotGroupRoomStatus({
  hostId,
  isVisible
}: {
  hostId: ExecutionHostId | null
  isVisible: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    if (!hostId || !isVisible || !loading) {
      return
    }
    const controller = new AbortController()
    void readBotGroupsForOpen(hostId, controller.signal).then(() => {
      if (!controller.signal.aborted) {
        setLoading(false)
      }
    })
    return () => controller.abort()
  }, [hostId, isVisible, loading])

  return (
    <div className="scrollbar-sleek flex h-full min-h-0 w-full flex-col items-center justify-center-safe gap-3 overflow-y-auto p-4 text-center">
      <p role="status" className="max-w-sm text-sm text-muted-foreground [overflow-wrap:anywhere]">
        {!hostId
          ? t(
              'bots.groups.chooseRoomComputer',
              'Open the group from the sidebar to choose its computer.'
            )
          : loading
            ? t('bots.groups.loadingGroup', 'Loading group…')
            : t(
                'bots.groups.roomUnavailable',
                'This group is unavailable. Check the connection or open the group from the sidebar.'
              )}
      </p>
      {hostId && !loading ? (
        <Button size="sm" variant="outline" onClick={() => setLoading(true)}>
          {t('bots.groups.retryOpen', 'Retry')}
        </Button>
      ) : null}
    </div>
  )
}
