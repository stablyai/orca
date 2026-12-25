import { describe, expect, it } from 'vitest'
import { RuntimeBrowserPageRegistry } from './runtime-browser-page-registry'

function createOpenerRegistry() {
  const pages = new RuntimeBrowserPageRegistry()
  const placement = {
    kind: 'client' as const,
    browserHostClientId: 'desktop-1',
    browserHostGeneration: 2,
    pageHostGeneration: 1
  }
  pages.publishClientPage({
    browserPageId: 'tab-1',
    workspaceId: 'repo::/worktree',
    browserProfileId: 'default',
    executionHostKey: 'exec-1',
    placement,
    pairedDeviceId: 'device-1',
    url: 'http://127.0.0.1:8000/',
    title: 'Opener',
    loading: false,
    active: true
  })
  return { pages, placement }
}

describe('runtime browser client popup attach sync', () => {
  it('drops adopted popups when opener switches profile or placement during attach recovery before finish', () => {
    const { pages, placement } = createOpenerRegistry()
    const adoptedPlacement = { ...placement, pageHostGeneration: 9 }
    pages.replaceClientPagePlacement('tab-1', placement, adoptedPlacement)

    const attachSnapshots = [
      {
        browserPageId: 'popup-90',
        openerBrowserPageId: 'tab-1',
        openerPageHostGeneration: placement.pageHostGeneration,
        revision: 2,
        url: 'http://127.0.0.1:8000/old-profile-popup.html',
        title: 'Old Profile Popup',
        loading: false
      }
    ]
    const sync = pages.popups.beginAttachSync(
      adoptedPlacement.browserHostClientId,
      adoptedPlacement.browserHostGeneration
    )
    sync.adoptOpener('tab-1', placement.pageHostGeneration, attachSnapshots)
    expect(pages.popups.get('popup-90')).toMatchObject({
      browserProfileId: 'default',
      placement: adoptedPlacement
    })

    // Opener switches profile during attach recovery before finish; old popup is retired.
    const switchedPlacement = { ...adoptedPlacement, pageHostGeneration: 10 }
    pages.replaceClientPagePlacement(
      'tab-1',
      adoptedPlacement,
      switchedPlacement,
      undefined,
      'work'
    )
    expect(pages.popups.get('popup-90')).toBeUndefined()

    // A live popup opened under the new profile before finish survives while popup-90 stays dropped.
    expect(
      pages.popups.upsert('tab-1', switchedPlacement, {
        browserPageId: 'popup-91',
        url: 'http://127.0.0.1:8000/work-popup.html',
        title: 'Work Profile Popup',
        loading: false,
        revision: 1
      })
    ).toBe(true)

    sync.finish(attachSnapshots)
    expect(pages.popups.get('popup-90')).toBeUndefined()
    expect(pages.popups.get('popup-91')).toMatchObject({
      browserPageId: 'popup-91',
      browserProfileId: 'work',
      placement: switchedPlacement
    })

    // Placement replacement without a profile switch also drops the adopted mapping before finish.
    const remountedPlacement = { ...switchedPlacement, pageHostGeneration: 11 }
    const remountSync = pages.popups.beginAttachSync(
      switchedPlacement.browserHostClientId,
      switchedPlacement.browserHostGeneration
    )
    const remountSnapshots = [
      {
        browserPageId: 'popup-92',
        openerBrowserPageId: 'tab-1',
        openerPageHostGeneration: switchedPlacement.pageHostGeneration,
        revision: 1,
        url: 'http://127.0.0.1:8000/pre-remount.html',
        title: 'Pre Remount',
        loading: false
      }
    ]
    remountSync.adoptOpener('tab-1', switchedPlacement.pageHostGeneration, remountSnapshots)
    pages.replaceClientPagePlacement('tab-1', switchedPlacement, remountedPlacement)
    remountSync.finish(remountSnapshots)
    expect(pages.popups.get('popup-92')).toBeUndefined()
  })

  it('preserves same-generation attach snapshots while letting newer live closes win', () => {
    const { pages, placement } = createOpenerRegistry()
    const snapshots = [
      {
        browserPageId: 'popup-10',
        openerBrowserPageId: 'tab-1',
        openerPageHostGeneration: placement.pageHostGeneration,
        revision: 2,
        url: 'http://127.0.0.1:8000/stay.html',
        title: 'Stay Open',
        loading: false
      },
      {
        browserPageId: 'popup-11',
        openerBrowserPageId: 'tab-1',
        openerPageHostGeneration: placement.pageHostGeneration,
        revision: 2,
        url: 'http://127.0.0.1:8000/closed.html',
        title: 'Closed Live',
        loading: false
      }
    ]

    const sync = pages.popups.beginAttachSync(
      placement.browserHostClientId,
      placement.browserHostGeneration
    )
    // Live close recorded after ready with revision > snapshot.revision must win over finish().
    expect(pages.popups.close('popup-11', 'tab-1', placement, 3)).toBe(false)
    sync.finish(snapshots)

    expect(pages.popups.get('popup-10')).toMatchObject({
      browserPageId: 'popup-10',
      title: 'Stay Open',
      placement
    })
    expect(pages.popups.get('popup-11')).toBeUndefined()
  })

  it('retires popups and drops adopted snapshots on a pure browserProfileId change without changing placement', () => {
    const { pages, placement } = createOpenerRegistry()
    const attachSnapshots = [
      {
        browserPageId: 'popup-95',
        openerBrowserPageId: 'tab-1',
        openerPageHostGeneration: placement.pageHostGeneration,
        revision: 2,
        url: 'http://127.0.0.1:8000/default-profile.html',
        title: 'Default Profile Popup',
        loading: false
      }
    ]
    const sync = pages.popups.beginAttachSync(
      placement.browserHostClientId,
      placement.browserHostGeneration
    )
    sync.adoptOpener('tab-1', placement.pageHostGeneration, attachSnapshots)
    expect(pages.popups.get('popup-95')).toMatchObject({
      browserProfileId: 'default',
      placement
    })

    // Switch ONLY browserProfileId while keeping the exact same placement.
    pages.replaceClientPagePlacement('tab-1', placement, placement, undefined, 'work')
    expect(pages.popups.get('popup-95')).toBeUndefined()

    // A live popup under the new profile survives while finish must not resurrect popup-95.
    expect(
      pages.popups.upsert('tab-1', placement, {
        browserPageId: 'popup-96',
        url: 'http://127.0.0.1:8000/work-only.html',
        title: 'Work Only Popup',
        loading: false,
        revision: 1
      })
    ).toBe(true)

    sync.finish(attachSnapshots)
    expect(pages.popups.get('popup-95')).toBeUndefined()
    expect(pages.popups.get('popup-96')).toMatchObject({
      browserPageId: 'popup-96',
      browserProfileId: 'work',
      placement
    })
  })
})
