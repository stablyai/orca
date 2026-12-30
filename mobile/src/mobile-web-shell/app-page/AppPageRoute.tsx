import { useMemo, useState, type ComponentType } from 'react'
import { peekSettledHostList } from '../../host-catalog/host-list-load-sharing'
import { useHomeSparePage } from '../../home/use-home-spare-page'
import { AppPageScreen } from './AppPageScreen'
import type { AppPageGeneration } from './app-page-generation'
import { appPageShownFor, refuseAppPageScreen } from './shared-app-page'

/** One of the app's own screens, drawn by the page that draws Home, or by the app's copy when it cannot. */
export function AppPageRoute(props: {
  pathname: string
  params?: Record<string, string>
  builtIn: ComponentType
}) {
  const { pathname, builtIn: BuiltIn } = props
  const [page, setPage] = useState(() => appPageShownFor(pathname))
  if (page === null) {
    return <BuiltIn />
  }
  return (
    <PageScreen
      pathname={pathname}
      {...(props.params === undefined ? {} : { params: props.params })}
      page={page}
      onFailed={(reason) => {
        console.warn('[app-page] showing the built-in screen', { pathname, reason })
        refuseAppPageScreen(pathname, page.buildId)
        setPage(null)
      }}
    />
  )
}

function PageScreen(props: {
  pathname: string
  params?: Record<string, string>
  page: AppPageGeneration
  onFailed: (reason: string) => void
}) {
  // The next screen opened from here finds a page already started, as from Home.
  const hostIds = useMemo(() => peekSettledHostList()?.catalog.map(({ id }) => id) ?? [], [])
  useHomeSparePage(hostIds)
  return (
    <AppPageScreen
      pathname={props.pathname}
      {...(props.params === undefined ? {} : { params: props.params })}
      generation={props.page}
      onPainted={onPainted}
      onFailed={props.onFailed}
    />
  )
}

const onPainted = (): void => {}
