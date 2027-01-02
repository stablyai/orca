import type { ComponentProps } from 'react'
import { OpensOverHome } from '../components/feedback/OpensOverHome'
import { useOpenOverHome } from '../navigation/open-beside'
import { MobileBrowserPane } from './MobileBrowserPane'
import { MobileBrowserSurface } from './MobileBrowserSurface'
import { MobileBrowserClientHostState } from './pane-view/MobileBrowserClientHostState'
import { useBrowserBinaryScreencastGrant } from './screencast/use-browser-binary-screencast-grant'

/** The page, streamed or drawn on the phone, or which desktop draws it when the host can't stream it here.
 *  Without a host id (a bare sign-in page) the page always streams. */
export function MobileBrowserTabBody({
  hostId,
  ...props
}: ComponentProps<typeof MobileBrowserPane> & { hostId?: string }) {
  const { clientHost, url } = props.tab
  const streams = useBrowserBinaryScreencastGrant()
  const openOverHome = useOpenOverHome()
  if (!clientHost && !streams && openOverHome) {
    return <OpensOverHome onOpen={openOverHome} />
  }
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
