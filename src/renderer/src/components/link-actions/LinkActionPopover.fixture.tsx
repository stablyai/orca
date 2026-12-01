import { useEffect, useState } from 'react'
import { setRendererUiLanguage } from '@/i18n/i18n'
import type { UiLanguage } from '../../../../shared/i18n/ui-language'
import { buildHttpLinkActions } from '@/lib/browser/navigation/http-link-destinations'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { LinkActionPopover } from './LinkActionPopover'
import type { LinkActionRequest } from './link-action-request'
import {
  isActiveDiscoveryTrigger,
  startLinkDiscoveryInteraction
} from './link-discovery-interaction'
import { domLinkDiscoveryTrigger } from './link-discovery-request'
import { noteIncomingLinkPatch } from '@/lib/links/preferences/link-preference-operation'

function urlRequest(rememberEligible: boolean): LinkActionRequest {
  return {
    anchorX: 24,
    anchorY: 24,
    destination: 'https://example.com/docs/getting-started',
    kind: 'url',
    // The real row labels, read after the fixture language is loaded.
    ...buildHttpLinkActions({ primary: 'system', alternate: 'orca' }, () => {}),
    restoreFocus: () => {},
    ...(rememberEligible ? { linkPreferenceHost: true, rememberEligible: true } : {})
  }
}

function Chooser({
  rememberEligible,
  language
}: {
  rememberEligible: boolean
  language?: UiLanguage
}): React.JSX.Element {
  const [request, setRequest] = useState<LinkActionRequest | null>(null)
  useEffect(() => {
    void (language ? setRendererUiLanguage(language) : Promise.resolve()).then(() =>
      setRequest(urlRequest(rememberEligible))
    )
  }, [language, rememberEligible])
  return (
    <div className="h-[230px] bg-background">
      <LinkActionPopover request={request} onClose={() => {}} onOpenSettings={() => {}} />
    </div>
  )
}

async function tickRemember(): Promise<void> {
  const deadline = performance.now() + 3000
  let row = document.querySelector<HTMLElement>('[role="menuitemcheckbox"]')
  while (!row && performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    row = document.querySelector<HTMLElement>('[role="menuitemcheckbox"]')
  }
  row?.click()
}

const chooser = (
  rememberEligible: boolean,
  language?: UiLanguage,
  tick = false
): ReturnType<typeof defineFixture> =>
  defineFixture({
    width: 340,
    render: () => (
      <Chooser rememberEligible={rememberEligible} {...(language ? { language } : {})} />
    ),
    ...(tick ? { interact: tickRemember } : {})
  })

/** Chat, terminal or dashboard plain click in Ask: the two browsers plus the Remember row. */
export const rememberRow = chooser(true)
export const rememberRowTicked = chooser(true, undefined, true)
export const rememberRowGerman = chooser(true, 'de')
export const rememberRowRussian = chooser(true, 'ru')
/** Sidebar and activity links keep today's chooser with no Remember row. */
export const withoutRemember = chooser(false)

function DiscoveryFixture({ bottom = false }): React.JSX.Element {
  const [request, setRequest] = useState<LinkActionRequest | null>(null)
  const [opened, setOpened] = useState<string[]>([])
  const interaction = request?.discovery
  useEffect(() => interaction?.dispose, [interaction])

  return (
    <div className="relative h-60 bg-background">
      <div className={`absolute right-2 w-28 break-all ${bottom ? 'bottom-2' : 'top-2'}`}>
        <a
          href="https://example.com/a-long-wrapped-link-at-the-edge"
          onClick={(event) => {
            event.preventDefault()
            const click = event.nativeEvent
            if (isActiveDiscoveryTrigger(click)) {
              return
            }
            const anchor = event.currentTarget
            const trigger = domLinkDiscoveryTrigger(anchor)
            const restore = () => anchor.focus({ preventScroll: true })
            const bounds = trigger.anchorRect(click)
            setRequest({
              kind: 'url',
              destination: anchor.href,
              anchorX: bounds.left,
              anchorY: bounds.top,
              discoveryAnchor: bounds,
              restoreFocus: restore,
              ...buildHttpLinkActions({ primary: 'system', alternate: 'orca' }, (destination) => {
                if (destination) {
                  setOpened((current) => [...current, destination])
                }
              }),
              discovery: startLinkDiscoveryInteraction(
                trigger,
                click,
                () => setRequest(null),
                restore
              )
            })
          }}
        >
          https://example.com/a-long-wrapped-link-at-the-edge
        </a>
      </div>
      <button
        className="absolute bottom-2 left-2"
        onClick={() => noteIncomingLinkPatch({ openLinksInAppPreferencePrompted: true }, {})}
      >
        Publish newer choice
      </button>
      <output data-discovery-opened>{opened.join(',')}</output>
      <LinkActionPopover request={request} onClose={() => setRequest(null)} />
    </div>
  )
}

export const discovery = defineFixture({ width: 340, render: () => <DiscoveryFixture /> })
export const discoveryBottom = defineFixture({
  width: 340,
  render: () => <DiscoveryFixture bottom />
})
