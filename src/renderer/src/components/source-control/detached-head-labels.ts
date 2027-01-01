import type { Translate } from '@/i18n/use-translate'

export function detachedHeadLabel(
  t: Translate,
  head: string,
  style: 'sidebar' | 'source-control' | 'review' = 'source-control'
): string {
  if (style === 'sidebar') {
    return t('sourceControl.detachedHead.sidebarLabel', 'Detached HEAD @ {{head}}', { head })
  }
  return style === 'review'
    ? t('sourceControl.detachedHead.reviewLabel', 'Detached HEAD | {{head}}', { head })
    : t('sourceControl.detachedHead.label', 'Detached HEAD · {{head}}', { head })
}

export function detachedHeadTooltip(t: Translate, head: string): string {
  return t('sourceControl.detachedHead.tooltip', 'Detached HEAD at {{head}}', { head })
}
