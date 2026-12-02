import { useMemo } from 'react'
import {
  matchPaletteExtraFields,
  type PaletteExtraResult,
  type PaletteExtraSource
} from '@/components/cmd-j/palette-extra-results'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { formatAgentTypeLabel } from '../../../../shared/agent-status/presentation/agent-type-label'
import { OfficeTile } from './SidebarOfficeRow'

const OFFICE_PALETTE_EMPTY_QUERY_CAP = 3

/** Offices in Cmd+J, matched by name or their agents; Enter opens the office. */
export function useOfficePaletteSource({
  query,
  visible
}: {
  query: string
  visible: boolean
}): PaletteExtraSource | null {
  const t = useTranslate()
  const shown = useAppStore((s) => s.settings?.showOfficeSection !== false)
  const offices = useAppStore((s) => s.offices)
  const results = useMemo((): PaletteExtraResult[] => {
    if (!shown || !visible) {
      return []
    }
    const typed = query.trim().length > 0
    // Newest activity first, as the empty query lists them.
    const ordered = [...offices].sort(
      (a, b) => (b.posts.at(-1)?.at ?? b.createdAt) - (a.posts.at(-1)?.at ?? a.createdAt)
    )
    return ordered.flatMap((office, order): PaletteExtraResult[] => {
      const id = `office:${office.id}`
      const members = office.members
        .filter((member) => member.enabled)
        .map((member) => formatAgentTypeLabel(member.agent))
      const line = t('office.palette.line', 'Office · {{agents}}', { agents: members.join(', ') })
      const match = typed
        ? matchPaletteExtraFields(
            id,
            [
              { id: 'name', text: office.name, role: 'primary' },
              { id: 'agents', text: members.join(' '), role: 'secondary' }
            ],
            query
          )
        : null
      if (typed && !match) {
        return []
      }
      return [
        {
          id,
          title: office.name,
          titleRanges: match?.rangesByField.get('name') ?? [],
          rank: match?.rank ?? null,
          qualityClass: match?.qualityClass ?? null,
          lastActiveAt: office.posts.at(-1)?.at ?? null,
          order,
          leading: <OfficeTile className="size-4" />,
          line,
          onSelect: () => useAppStore.getState().openOffice(office.id)
        }
      ]
    })
  }, [offices, query, shown, t, visible])
  return useMemo(
    () =>
      shown && offices.length > 0
        ? {
            id: 'offices',
            catalogSize: offices.length,
            sectionLabel: (translate) => translate('office.palette.section', 'Offices'),
            emptyQueryCap: OFFICE_PALETTE_EMPTY_QUERY_CAP,
            emptyQueryPlacement: 'last',
            typedPlacement: 'before-workspaces',
            leadsOnTie: false,
            results
          }
        : null,
    [offices.length, results, shown]
  )
}
