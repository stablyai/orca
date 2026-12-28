import type { ComponentProps } from 'react'
import { MobileBrowserPane } from './MobileBrowserPane'
import { MobileBrowserSurface } from './MobileBrowserSurface'
import { MobileBrowserClientHostState } from './pane-view/MobileBrowserClientHostState'

/** The page, streamed or drawn on the phone, or which desktop draws it when the host can't stream it here.
 *  Without a host id (a bare sign-in page) the page always streams. */
export function MobileBrowserTabBody({
  hostId,
  ...props
}: ComponentProps<typeof MobileBrowserPane> & { hostId?: string }) {
  const { clientHost, url } = props.tab
  return clientHost ? (
    <MobileBrowserClientHostState
      clientHost={clientHost}
      url={url}
      bottomInset={props.bottomInset}
      onToast={props.onToast}
    />
  ) : hostId && !props.bare ? (
    <MobileBrowserSurface {...props} hostId={hostId} />
  ) : (
    <MobileBrowserPane {...props} />
  )
}
