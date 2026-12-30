import { normalizeTabColor } from '#shared/workspace-layout/tab-color'
import type { Translate } from '@/i18n/use-translate'

export type TabColorPresetEntry = {
  value: string | null
  label: string
}

export function getTabColorPresetEntries(t: Translate): TabColorPresetEntry[] {
  return [
    {
      value: null,
      label: t('auto.components.tab.bar.SortableTabContextMenu.20baa43c05', 'None')
    },
    {
      value: '#3b82f6',
      label: t('auto.components.tab.bar.SortableTabContextMenu.cb3eadefd2', 'Blue')
    },
    {
      value: '#a855f7',
      label: t('auto.components.tab.bar.SortableTabContextMenu.c2d8b0991f', 'Purple')
    },
    {
      value: '#ec4899',
      label: t('auto.components.tab.bar.SortableTabContextMenu.03cf6dab1a', 'Pink')
    },
    {
      value: '#ef4444',
      label: t('auto.components.tab.bar.SortableTabContextMenu.620aec6729', 'Red')
    },
    {
      value: '#f97316',
      label: t('auto.components.tab.bar.SortableTabContextMenu.a47629b3cf', 'Orange')
    },
    {
      value: '#eab308',
      label: t('auto.components.tab.bar.SortableTabContextMenu.69682e2ce4', 'Yellow')
    },
    {
      value: '#22c55e',
      label: t('auto.components.tab.bar.SortableTabContextMenu.be905e9b0a', 'Green')
    },
    {
      value: '#14b8a6',
      label: t('auto.components.tab.bar.SortableTabContextMenu.845576bed1', 'Teal')
    },
    {
      value: '#9ca3af',
      label: t('auto.components.tab.bar.SortableTabContextMenu.7703990447', 'Gray')
    }
  ]
}

export function getTabColorLabel(color: string | null | undefined, t: Translate): string | null {
  const normalized = normalizeTabColor(color)
  if (normalized === null) {
    return null
  }
  return (
    getTabColorPresetEntries(t).find((entry) => entry.value === normalized)?.label ?? normalized
  )
}
