import { SquarePen } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { getTabRootStateClasses } from '../tab-bar/strip/drop-indicator'
import { preventMiddleButtonDefault } from '../tab-bar/strip/middle-button-default-guard'
import { SortableTabCloseButton } from '../tab-bar/terminal-tabs/SortableTabCloseButton'

/** The start page's tab, drawn as the selected tab of the strip it sits in. */
export function StartPageTab({
  startsThread,
  onActivate,
  onClose
}: {
  startsThread: boolean
  onActivate: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const title = startsThread
    ? t('threads.new', 'New thread')
    : t('startPage.newWorkspace', 'New workspace')
  return (
    <div
      data-start-page-tab=""
      data-closes-on-middle-click="true"
      onClick={onActivate}
      // As on every tab: closing on press would paste the X11 selection into what is under it.
      onMouseDown={preventMiddleButtonDefault}
      onMouseUp={preventMiddleButtonDefault}
      onAuxClick={(event) => {
        if (event.button === 1) {
          event.preventDefault()
          onClose()
        }
      }}
      className={`titlebar-no-drag group relative flex h-pill min-w-0 items-center px-2 text-xs select-none ${getTabRootStateClasses(true)}`}
    >
      <SquarePen aria-hidden className="mr-1 size-3 shrink-0" />
      <span className="mr-1 min-w-0 truncate">{title}</span>
      <SortableTabCloseButton tabTitle={title} isActive isPinned={false} onClose={onClose} />
    </div>
  )
}
