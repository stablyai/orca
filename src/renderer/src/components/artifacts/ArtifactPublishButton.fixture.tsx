import type { OrcaProfileAuthStatus } from '#shared/orca-profiles/orca-profiles'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { ArtifactPublishButton } from './ArtifactPublishButton'

const SHARE_URL = 'https://share.example.com/a/sample_report_7Qx2'

const SIGNED_IN: OrcaProfileAuthStatus = {
  activeProfileId: 'sample',
  configured: true,
  state: 'connected',
  persistence: 'encrypted',
  cloud: { cloudProfileId: 'sample', userId: 'sample', email: 'sam@example.com', linkedAt: 0 }
}
const SIGNED_OUT: OrcaProfileAuthStatus = {
  activeProfileId: 'sample',
  configured: true,
  state: 'local',
  persistence: 'none'
}
const SHARING_ON = { ...getDefaultSettings('~'), artifactSharingEnabled: true }
const SHARING_OFF = { ...SHARING_ON, artifactSharingEnabled: false }

type Publish = 'created' | 'updated' | 'fails' | 'pending'

function answerRuntime(existingLink: string | null, publish: Publish): void {
  const reply = (value: unknown): unknown => ({
    id: 'fixture',
    ok: true,
    result: { status: 'ok', value },
    _meta: { runtimeId: 'fixture' }
  })
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async ({ method }: { method: string }) => {
      if (method === 'artifacts.getPublishedLink') {
        return reply(existingLink ? { shareUrl: existingLink } : null)
      }
      if (publish === 'pending') {
        return new Promise(() => {})
      }
      return publish === 'fails'
        ? { id: 'fixture', ok: false, error: { code: 'offline', message: 'offline' } }
        : reply({
            change: publish,
            item: { shareUrl: SHARE_URL, artifact: { slug: 'sample_report_7Qx2' } }
          })
    }
  })
  Reflect.set(window.api, 'ui', { ...window.api.ui, writeClipboardText: async () => {} })
}

function popover(
  orcaProfileAuthStatus: OrcaProfileAuthStatus,
  settings: typeof SHARING_ON,
  {
    existingLink = null,
    publish = 'created'
  }: { existingLink?: string | null; publish?: Publish } = {}
): ReturnType<typeof defineFixture> {
  return defineFixture({
    width: 380,
    store: { orcaProfileAuthStatus, settings },
    setup: () => answerRuntime(existingLink, publish),
    render: () => (
      <div className="flex h-96 items-start justify-end p-3">
        <ArtifactPublishButton
          sourceKey="/workspace/report.html"
          createRequest={async () => ({
            sourceKey: '/workspace/report.html',
            content: '<p>Sample</p>',
            contentType: 'text/html',
            fileName: 'report.html'
          })}
        />
      </div>
    ),
    interact: async (frame) => {
      frame.querySelector('button')?.click()
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  })
}

const SHARED = { existingLink: SHARE_URL }

export const created = popover(SIGNED_IN, SHARING_ON)
export const publishing = popover(SIGNED_IN, SHARING_ON, { publish: 'pending' })
export const failed = popover(SIGNED_IN, SHARING_ON, { publish: 'fails' })
export const updated = popover(SIGNED_IN, SHARING_ON, { ...SHARED, publish: 'updated' })
export const signedOut = popover(SIGNED_OUT, SHARING_ON)
export const sharingOff = popover(SIGNED_IN, SHARING_OFF)
export const signedOutSharingOff = popover(SIGNED_OUT, SHARING_OFF)
export const sharedThenTurnedOff = popover(SIGNED_IN, SHARING_OFF, SHARED)
