import { useEffect, useState } from 'react'
import { Collapse } from '@/components/ui/collapse'
import { AttentionDot } from '@/components/bots/needs-you/AttentionDot'
import { eventWithPlace } from '@/components/bots/automations/bot-automation-when'
import { useTranslate } from '@/i18n/use-translate'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationOwnerRef } from '#shared/automations/ownership/automation-owner-ref'
import { ownerKey } from '#shared/automations/ownership/automation-owner-key'
import { cloudEventRules } from '#shared/bot-event-sources'
import {
  automationAuthorityCatalogKey,
  type AutomationHostCatalogEntry
} from '../hosts/automation-host-catalog-types'
import { subscribeAutomationHostInvalidation } from '../hosts/automation-host-invalidation-window-events'
import { readOmittedRuleIds } from '../hosts/automation-omitted-rules-client'
import { AutomationWontFireNote } from './AutomationWontFireNote'

const NONE: readonly string[] = []

/** Names the event rules past the host's Orca Cloud limit. Key it by owner and automation. */
function OmittedRulesNote({
  automation,
  owner: listedOwner,
  className
}: {
  automation: Pick<Automation, 'id' | 'enabled' | 'on'>
  owner: AutomationOwnerRef
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  // The catalog rebuilds equal owners; keep the first so that re-reads nothing.
  const [owner] = useState(listedOwner)
  const [omittedIds, setOmittedIds] = useState(NONE)
  const { id } = automation
  const listens = automation.enabled && cloudEventRules(automation.on ?? []).length > 0

  useEffect(() => {
    if (!listens) {
      return
    }
    let latest = 0
    const read = async (): Promise<void> => {
      latest += 1
      const current = latest
      // A failed read says nothing new, so the last answer stays.
      const ids = await readOmittedRuleIds(owner, id).catch(() => null)
      if (ids && current === latest) {
        setOmittedIds(ids)
      }
    }
    void read()
    const authority = automationAuthorityCatalogKey(owner.authority)
    // The limit is the whole host's, so a change to any of its automations can move it.
    const unsubscribe = subscribeAutomationHostInvalidation((event) => {
      if (automationAuthorityCatalogKey(event.authority) === authority) {
        void read()
      }
    })
    return () => {
      latest = -1
      unsubscribe()
    }
  }, [id, listens, owner])

  const omitted = listens
    ? (automation.on ?? []).filter((rule) => omittedIds.includes(rule.id))
    : []
  return (
    <Collapse open={omitted.length > 0}>
      {omitted.length > 0 ? (
        <div className={className}>
          <div className="mt-1 flex gap-1.5 text-xs text-muted-foreground">
            <span className="flex h-4 items-center">
              <AttentionDot />
            </span>
            <div className="min-w-0 break-words">
              <p>
                {t(
                  'automations.omittedRules',
                  'Won’t run on these events: its host has more event rules than Orca Cloud allows. Pause or remove unused rules to make room.'
                )}
              </p>
              <p className="text-foreground">
                {[...new Set(omitted.map(eventWithPlace))].join(' · ')}
              </p>
            </div>
          </div>
        </div>
      ) : null}
    </Collapse>
  )
}

/** What keeps a bot automation, or some of its events, from running. */
export function AutomationBotNotes({
  automation,
  host,
  className
}: {
  automation: Automation
  host: Pick<AutomationHostCatalogEntry, 'owner'> | null | undefined
  className?: string
}): React.JSX.Element {
  const owner = host?.owner
  return (
    <>
      <AutomationWontFireNote automation={automation} className={className} />
      {owner ? (
        <OmittedRulesNote
          key={`${ownerKey(owner)}:${automation.id}`}
          automation={automation}
          owner={owner}
          className={className}
        />
      ) : null}
    </>
  )
}
