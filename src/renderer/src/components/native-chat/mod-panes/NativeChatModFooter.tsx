import { useContext, useMemo, type ReactNode } from 'react'
import {
  NativeChatModSitesContext,
  NativeChatModStatusContext
} from './native-chat-mod-panes-context'
import { ModSiteCompactContext } from './NativeChatModPaneTree'
import { NativeChatModBeside } from './NativeChatModBeside'
import { NativeChatModSite } from './NativeChatModSite'

// Orca has no mode labels of its own here; mods add theirs.
const NO_MODES = { modes: [] }

function modeLabels(props: Record<string, unknown> | null): string {
  return Array.isArray(props?.modes)
    ? props.modes.filter((mode) => typeof mode === 'string').join(' · ')
    : ''
}

/** The line under the composer: Orca's own at the left, then mods' status lines and the labels and
 *  controls they add (`$.ui.status`, `SessionMode`). Orca's own stands alone while there are none. */
export function NativeChatModFooter({
  isWorking = false,
  children
}: {
  isWorking?: boolean
  children?: ReactNode
}): React.JSX.Element {
  const offered = useContext(NativeChatModSitesContext) !== null
  const status = useContext(NativeChatModStatusContext)
  // Orca draws no hint line of its own here; a mod may add one.
  const hint = useMemo(() => ({ isDraft: false, isWorking, hint: '' }), [isWorking])
  return (
    // One element either way, so Orca's own is not mounted again when a mod loads.
    <div className={offered ? 'flex min-w-0 items-center gap-3' : 'contents'}>
      <div className={offered ? 'min-w-0 flex-1' : 'contents'}>{children}</div>
      {offered ? (
        <ModSiteCompactContext value={true}>
          {status.map(({ plugin, text }) => (
            <span
              key={plugin}
              title={plugin}
              className="mt-1 min-w-0 truncate text-2xs text-chat-foreground-faint"
            >
              {text}
            </span>
          ))}
          <NativeChatModSite
            component="PromptHint"
            instanceId="prompt-hint"
            props={hint}
            className="mt-1"
          >
            {(props) =>
              typeof props?.hint === 'string' && props.hint ? (
                <span className="mt-1 min-w-0 truncate text-2xs text-chat-foreground-faint">
                  {props.hint}
                </span>
              ) : null
            }
          </NativeChatModSite>
          <NativeChatModSite
            component="SessionMode"
            instanceId="session-mode"
            props={NO_MODES}
            className="mt-1 mr-3 max-w-1/2"
          >
            {(props) => {
              const label = modeLabels(props)
              return label ? (
                <span
                  title={label}
                  className="mt-1 mr-3 max-w-1/2 min-w-0 truncate text-2xs text-chat-foreground-faint"
                >
                  {label}
                </span>
              ) : null
            }}
          </NativeChatModSite>
          <NativeChatModBeside isWorking={isWorking} />
        </ModSiteCompactContext>
      ) : null}
    </div>
  )
}
