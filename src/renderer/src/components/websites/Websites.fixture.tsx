import type React from 'react'
import { AppRail } from '@/components/app-rail/AppRail'
import { WebsitesPluginGroup } from '@/components/plugins/list/WebsitesPluginGroup'
import { PluginPageIconRow } from '@/components/sidebar/chrome/PluginPageIconRow'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { PinnedWebsite } from '#shared/browser/pinned-websites'
import type { BrowserHistoryEntry } from '#shared/browser/workspaces/browser-workspace-types'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { openWebsiteDialog } from '@/lib/websites/pinned-websites'
import { WebsiteSignInGuide } from './WebsiteSignInGuide'
import WebsiteDialog from './WebsiteDialog'

const mark = (fill: string, path: string): string =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="${fill}"/><path d="${path}" stroke="#fff" stroke-width="1.5" fill="none"/></svg>`)}`

const site = (id: string, url: string, name: string, extra: Partial<PinnedWebsite> = {}) => ({
  id,
  url,
  name,
  icon: 'site' as const,
  iconUrl: null,
  customIconUrl: null,
  color: '#8b5cf6',
  profileId: null,
  links: 'orca' as const,
  ...extra
})

const TRACKER = site('tracker', 'https://tracker.example/inbox', 'Tracker', {
  iconUrl: mark('#5e6ad2', 'M4 9l3 3 5-7')
})
const SITES: PinnedWebsite[] = [
  TRACKER,
  site('docs', 'http://localhost:3000/', 'Docs', { color: '#14b8a6' }),
  site('wiki', 'https://wiki.example/', 'Wiki', { color: '#f97316' })
]

const visit = (url: string, title: string, faviconUrl: string | null): BrowserHistoryEntry => ({
  url,
  normalizedUrl: url,
  title,
  faviconUrl,
  lastVisitedAt: Date.now(),
  visitCount: 4
})

const store = {
  settings: { ...getDefaultSettings('/fixture'), experimentalAppRail: true, pinnedWebsites: SITES },
  browserUrlHistory: [
    visit('https://design.example/files', 'Files', mark('#ec4899', 'M4 4h8v8H4z')),
    visit('https://calendar.sample.dev/week', 'This week', mark('#ef4444', 'M4 7h8M8 4v8')),
    visit('https://code.example/notifications', 'Notifications', mark('#57606a', 'M5 5l6 6')),
    visit('https://tracker.example/inbox', 'Inbox', null)
  ]
}

function type(text: string): void {
  const input = document.querySelector<HTMLInputElement>('[data-slot="dialog-content"] input')
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (input && setValue) {
    setValue.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const pin = (text?: string, then?: () => void) =>
  defineFixture({
    width: 620,
    store,
    setup: () => openWebsiteDialog({ kind: 'pin' }),
    render: () => (
      <div className="h-[520px] bg-background">
        <WebsiteDialog />
      </div>
    ),
    interact: async () => {
      await pause(300)
      if (text !== undefined) {
        type(text)
        await pause(900)
      }
      then?.()
      await pause(300)
    }
  })

const openOptions = (): void =>
  [...document.querySelectorAll<HTMLElement>('[data-slot="dialog-content"] button')]
    .find((button) => button.textContent?.includes('Options'))
    ?.click()

export const pinEmpty = pin()
export const pinAddress = pin('board.example/team')
export const pinOptions = pin('board.example/team', openOptions)
export const pinLocal = pin('localhost:5173')
export const pinInvalid = pin('linear dot app')
export const pinInsecure = pin('http://news.example')
export const pinDuplicate = pin('tracker.example/inbox')

/** Goes through the real file input, so reading and redrawing an SVG is exercised too. */
function upload(name: string, type: string, text: string): void {
  const input = document.querySelector<HTMLInputElement>('[data-slot="dialog-content"] [type=file]')
  const files = new DataTransfer()
  files.items.add(new File([text], name, { type }))
  if (input) {
    input.files = files.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }
}

const editWithUpload = (name: string, type: string, text: string) =>
  defineFixture({
    width: 620,
    store,
    setup: () => openWebsiteDialog({ kind: 'edit', websiteId: 'tracker' }),
    render: () => (
      <div className="h-[560px] bg-background">
        <WebsiteDialog />
      </div>
    ),
    interact: async () => {
      await pause(400)
      upload(name, type, text)
      await pause(400)
    }
  })

export const editCustomSvg = editWithUpload(
  'rocket.svg',
  'image/svg+xml',
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><script>document.title="ran"</script><circle cx="12" cy="12" r="12" fill="#f59e0b"/><path d="M12 5l5 12H7z" fill="#fff"/></svg>'
)
export const editBadImage = editWithUpload('broken.png', 'image/png', 'not an image')

export const edit = defineFixture({
  width: 620,
  store,
  setup: () => openWebsiteDialog({ kind: 'edit', websiteId: 'tracker' }),
  render: () => (
    <div className="h-[560px] bg-background">
      <WebsiteDialog />
    </div>
  ),
  interact: () => pause(500)
})

const press = (selector: string): void => {
  const element = document.querySelector<HTMLElement>(selector)
  element?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  element?.click()
}

function Rail(): React.JSX.Element {
  return (
    <div className="flex h-[620px] bg-background">
      <AppRail listVisible />
      <div className="w-[260px] bg-worktree-sidebar" />
    </div>
  )
}

export const railMenu = defineFixture({
  width: 340,
  store,
  render: () => <Rail />,
  interact: () => press('[data-app-rail-item="customize"]')
})

export const railContextMenu = defineFixture({
  width: 340,
  store,
  render: () => <Rail />,
  interact: () => {
    const icon = document.querySelector('[data-plugin-page="website:tracker"]')
    const box = icon?.getBoundingClientRect()
    icon?.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, clientX: box?.right, clientY: box?.top })
    )
  }
})

export const iconRow = defineFixture({
  width: 260,
  store,
  setup: () => useAppStore.setState({ sidebarWidth: 260 }),
  render: () => (
    <div className="h-[260px] bg-worktree-sidebar p-2">
      <PluginPageIconRow />
    </div>
  ),
  interact: () => press('[data-plugin-pages-more]')
})

export const signInGuide = defineFixture({
  width: 860,
  store,
  render: () => <WebsiteSignInGuide site={TRACKER} browserPageId="fixture-page" />
})

export const pluginsPageRow = defineFixture({
  width: 860,
  store,
  render: () => <WebsitesPluginGroup />
})
