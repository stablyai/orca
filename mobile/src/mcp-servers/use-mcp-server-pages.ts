import { useEffect, useRef, useState } from 'react'
import { useOptionPager } from '../components/bottom-drawer/BottomDrawer'
import { useFirstBeside, useListBeside, type Unasked } from '../layout/list-beside'
import { useBackClaim } from '../navigation/use-back-claim'
import type { PhoneMcpServer } from './mcp-server-operations'

/** The page of the server picked in the list, with its Workspaces over it. `servers` is undefined until they are read. */
export function useMcpServerPages(
  servers: readonly PhoneMcpServer[] | undefined,
  onOpen: () => void
) {
  const pager = useOptionPager<'server'>()
  const workspacesPager = useOptionPager<'workspaces'>()
  const [openedId, setOpenedId] = useState<string | null>(null)
  const own = useListBeside()
  const found = servers?.find((server) => server.id === openedId) ?? null
  // A removed server's page keeps its last read while it slides away.
  const [lastOpened, setLastOpened] = useState<PhoneMcpServer | null>(null)
  if (found && found !== lastOpened) {
    setLastOpened(found)
  }
  // A server removed here or elsewhere takes its page with it.
  const gone = openedId !== null && servers !== undefined && found === null
  if (gone && own.beside) {
    setOpenedId(null)
  }
  const { close, forget, open: slideIn, show } = pager
  const { forget: forgetWorkspaces } = workspacesPager
  const orphaned = own.beside && openedId === null && pager.page !== null
  useEffect(() => {
    if (gone || orphaned) {
      forgetWorkspaces()
    }
    if (orphaned) {
      forget()
    } else if (gone) {
      close()
    }
  }, [close, forget, forgetWorkspaces, gone, orphaned])
  const unasked = useRef<Unasked>(null)
  const open = (server: PhoneMcpServer) => {
    unasked.current = null
    onOpen()
    setOpenedId(server.id)
    if (own.beside) {
      forgetWorkspaces()
      show('server')
    } else {
      slideIn('server')
    }
  }
  const first = servers?.find((server) => !server.plugin) ?? servers?.[0]
  const picked = pager.page ? openedId : null
  const touch = useFirstBeside(own, {
    unasked,
    picked,
    first: first?.id ?? null,
    show: () => first && open(first),
    drop: () => {
      forgetWorkspaces()
      forget()
      setOpenedId(null)
    }
  })
  /** Null while the list stands beside the page. */
  const back = own.beside ? null : (own.showList ?? close)
  const topBack = workspacesPager.page ? workspacesPager.close : back
  useBackClaim(
    pager.page && topBack
      ? () => {
          topBack()
          return true
        }
      : null
  )
  return {
    own,
    pager,
    workspacesPager,
    opened: openedId === null ? null : (found ?? lastOpened),
    picked,
    open,
    back,
    touch
  }
}
