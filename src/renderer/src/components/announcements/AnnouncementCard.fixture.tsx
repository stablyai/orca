import { defineFixture } from '@/component-fixtures/component-fixture'
import type { RemoteAnnouncement } from '#shared/announcements/remote-announcement'
import { AnnouncementCard } from './AnnouncementCard'
import { FloatingAnnouncement } from './AnnouncementHosts'
import { AnnouncementDialog } from './AnnouncementDialog'

const artwork = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="640" height="360"><rect width="640" height="360" fill="#17424d"/><g font-family="Geist,system-ui,sans-serif" font-size="27" fill="#e9eff0"><rect x="64" y="44" width="400" height="360" rx="22" fill="#10262c"/><text x="98" y="98" font-size="21" fill="#7f9ca3">Workspaces</text><text x="98" y="156">checkout-flow</text><rect x="82" y="182" width="364" height="62" rx="13" fill="#2b6977" stroke="#8fd0df" stroke-width="2.5"/><text x="98" y="222">billing-api</text><text x="98" y="288" fill="#a9bdc1">mobile-login</text><g transform="translate(312 188) rotate(-3)"><rect width="262" height="66" rx="15" fill="#fbfcfc"/><circle cx="32" cy="33" r="8" fill="#d99a1c"/><text x="54" y="42" font-size="26" fill="#14262b">Fix refund bug</text></g></g></svg>'
)}`

const drag: RemoteAnnouncement = {
  id: 'drag',
  startsAt: '2026-12-29T18:19:52Z',
  minVersion: '1.4.327',
  design: 'auto',
  badge: '1.4.327',
  title: 'Drag tabs between workspaces',
  body: 'Drop a chat, terminal or browser tab on any workspace in the sidebar.',
  image: artwork,
  action: { label: 'Full changelog', url: 'https://orca.dev/changelog' },
  demos: [
    {
      title: 'Drag tabs between workspaces',
      body: 'Drop a chat, terminal or browser tab on any workspace in the sidebar.',
      media: artwork
    },
    {
      title: 'See the edit before you approve it',
      body: 'The changed lines now show in red and green right on the approval card, for Claude, Codex and OpenCode.',
      media: `${artwork}#2`
    },
    {
      title: 'Watch commands run live',
      body: 'Open a running Claude command to follow its newest output.',
      media: `${artwork}#3`
    }
  ]
}
const noop = (): void => {}

const sidebar = (announcement: RemoteAnnouncement) =>
  defineFixture({
    width: 280,
    render: () => (
      <div className="bg-worktree-sidebar p-2">
        <AnnouncementCard announcement={announcement} onOpen={noop} onClose={noop} />
      </div>
    )
  })

export const image = sidebar(drag)
export const text = sidebar({ ...drag, image: undefined })
export const cover = sidebar({ ...drag, design: 'cover' })
export const brokenImage = sidebar({ ...drag, image: 'data:image/png;base64,AAAA' })
export const corner = defineFixture({
  width: 400,
  render: () => (
    <div className="p-5">
      <AnnouncementCard announcement={{ ...drag, design: 'corner' }} onOpen={noop} onClose={noop} />
    </div>
  )
})
export const dialog = defineFixture({
  width: 900,
  render: () => (
    <div className="h-[620px]">
      <AnnouncementDialog
        announcement={drag}
        demos={drag.demos ?? []}
        open
        onAction={noop}
        onClose={noop}
      />
    </div>
  )
})

export const floating = defineFixture({
  width: 660,
  render: () => (
    <div className="flex h-[400px] bg-background">
      <div className="flex w-56 flex-col overflow-hidden border-r border-border bg-worktree-sidebar">
        <div className="grow p-3 text-sm">Workspaces</div>
        <div className="shrink-0 border-t border-border p-3 text-sm [anchor-name:--orca-sidebar-footer]">
          Settings
        </div>
      </div>
      <FloatingAnnouncement>
        <AnnouncementCard
          announcement={{
            ...drag,
            title:
              'Drag tabs between workspaces and keep the full conversation together on every device'
          }}
          onOpen={noop}
          onClose={noop}
        />
      </FloatingAnnouncement>
    </div>
  )
})
