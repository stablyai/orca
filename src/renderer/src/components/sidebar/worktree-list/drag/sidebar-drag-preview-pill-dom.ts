import React from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Users, type LucideIcon } from 'lucide-react'
import { getRepoLucideIcon } from '@/components/repo/repo-icon'
import { translate } from '@/i18n/i18n'
import {
  DEFAULT_REPO_BADGE_COLOR,
  softMarkColors
} from '../../../../../../shared/repository/appearance/repo-badge-color'
import type { RepoMarkAppearance } from '../../../../../../shared/repository/appearance/repo-mark-appearance'
import { monogramFontScale } from '../../../../../../shared/repository/appearance/repo-monogram'
import {
  MAX_SIDEBAR_DRAG_PREVIEW_FACES,
  resolveDragPreviewLabel,
  selectDragPreviewEntries,
  type SidebarDragPreviewEntry,
  type SidebarDragPreviewLabelSpec
} from './sidebar-drag-preview-model'

export const POINTER_DRAG_PILL_ATTR = 'data-worktree-sidebar-drag-pill'
const POINTER_DRAG_PILL_AVATARS_ATTR = 'data-worktree-sidebar-drag-pill-avatars'
const POINTER_DRAG_PILL_AVATAR_ATTR = 'data-worktree-sidebar-drag-pill-avatar'
const POINTER_DRAG_PILL_LABEL_ATTR = 'data-worktree-sidebar-drag-pill-label'

export type SidebarDragPreviewPillSpec =
  | {
      kind: 'bot-entries'
      pressed: SidebarDragPreviewEntry<HTMLElement>
      selected: readonly SidebarDragPreviewEntry<HTMLElement>[]
      /** Full selection kinds (including offscreen rows) so mixed counts stay accurate. */
      labelEntries?: readonly Pick<SidebarDragPreviewEntry, 'kind'>[]
      totalCount: number
    }
  | {
      kind: 'workspaces'
      pressed: SidebarDragPreviewEntry<RepoMarkAppearance>
      selected: readonly SidebarDragPreviewEntry<RepoMarkAppearance>[]
      totalCount: number
    }

export function extractSidebarRowTitle(row: HTMLElement): string {
  const titleEl = row.querySelector<HTMLElement>('[data-worktree-title-inline-rename]')
  if (titleEl) {
    let text = ''
    for (const node of titleEl.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        text += node.textContent ?? ''
      } else if (node instanceof HTMLElement && !node.classList.contains('sr-only')) {
        text += node.textContent ?? ''
      }
    }
    const trimmed = text.trim()
    if (trimmed) {
      return trimmed
    }
  }
  return row.textContent?.trim().split('\n')[0]?.trim() ?? ''
}

function renderLucideIconSvg(Icon: LucideIcon, size: number): SVGSVGElement | null {
  const host = document.createElement('span')
  const root = createRoot(host)
  try {
    flushSync(() => {
      root.render(React.createElement(Icon, { size, strokeWidth: 2, 'aria-hidden': true }))
    })
    const cloned =
      host.firstElementChild instanceof SVGSVGElement
        ? host.firstElementChild.cloneNode(true)
        : null
    return cloned instanceof SVGSVGElement ? cloned : null
  } finally {
    root.unmount()
  }
}

function cloneScaledGroupFaces(
  row: HTMLElement,
  targetSizePx: number,
  insetPx: number,
  cloneSource: (source: HTMLElement) => HTMLElement
): HTMLElement | null {
  const faces = row.querySelector<HTMLElement>('[data-testid="bot-group-faces"]')
  if (!faces) {
    return null
  }
  const nativeSize = Math.max(faces.offsetWidth || 32, 1)
  const clone = cloneSource(faces)
  const scale = targetSizePx / nativeSize
  clone.style.position = 'absolute'
  clone.style.left = `${insetPx}px`
  clone.style.top = `${insetPx}px`
  clone.style.width = `${nativeSize}px`
  clone.style.height = `${nativeSize}px`
  clone.style.transform = `scale(${scale})`
  clone.style.transformOrigin = 'top left'
  return clone
}

function buildBotOrGroupAvatar(
  entry: SidebarDragPreviewEntry<HTMLElement>,
  index: number,
  cloneSource: (source: HTMLElement) => HTMLElement
): HTMLElement {
  const chip = document.createElement('span')
  chip.setAttribute(POINTER_DRAG_PILL_AVATAR_ATTR, 'true')
  chip.setAttribute('data-pill-avatar-index', String(index))
  chip.style.zIndex = String(MAX_SIDEBAR_DRAG_PREVIEW_FACES - index)

  if (entry.kind === 'group') {
    const scaled = cloneScaledGroupFaces(entry.data, 18, 2, cloneSource)
    if (scaled) {
      chip.setAttribute('data-pill-avatar-group', 'true')
      chip.appendChild(scaled)
      return chip
    }
    const usersIcon = renderLucideIconSvg(Users, 12)
    if (usersIcon) {
      chip.appendChild(usersIcon)
    }
    return chip
  }

  const img = entry.data.querySelector<HTMLImageElement>('img')
  if (img) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cloneNode preserves HTMLImageElement.
    const clonedImg = img.cloneNode(false) as HTMLImageElement
    clonedImg.alt = ''
    chip.appendChild(clonedImg)
    return chip
  }

  const initial = extractSidebarRowTitle(entry.data).slice(0, 1).toUpperCase() || '?'
  const text = document.createElement('span')
  text.style.fontSize = '11px'
  text.style.fontWeight = '600'
  text.textContent = initial
  chip.appendChild(text)
  return chip
}

function buildWorkspaceProjectBadge(appearance: RepoMarkAppearance, index: number): HTMLElement {
  const chip = document.createElement('span')
  chip.setAttribute(POINTER_DRAG_PILL_AVATAR_ATTR, 'true')
  chip.setAttribute('data-pill-avatar-project', 'true')
  chip.setAttribute('data-pill-avatar-index', String(index))
  chip.style.zIndex = String(MAX_SIDEBAR_DRAG_PREVIEW_FACES - index)

  const { icon, color } = appearance
  if (icon.type === 'letters') {
    const light = softMarkColors(color, 'light')
    const dark = softMarkColors(color, 'dark')
    chip.setAttribute('data-pill-project-letters', 'true')
    chip.style.setProperty('--mark-bg-light', light.background)
    chip.style.setProperty('--mark-bg-dark', dark.background)
    chip.style.setProperty('--mark-fg-light', light.foreground)
    chip.style.setProperty('--mark-fg-dark', dark.foreground)
    const text = document.createElement('span')
    text.style.fontSize = `${Math.round(monogramFontScale(icon.text) * 22 * 10) / 10}px`
    text.style.lineHeight = '1'
    text.style.fontWeight = '600'
    text.textContent = icon.text
    chip.appendChild(text)
    return chip
  }

  if (icon.type === 'image') {
    const img = document.createElement('img')
    img.src = icon.src
    img.alt = ''
    chip.appendChild(img)
    return chip
  }

  if (icon.type === 'emoji') {
    const base = color === DEFAULT_REPO_BADGE_COLOR ? 'var(--foreground)' : color
    const fill = color === DEFAULT_REPO_BADGE_COLOR ? 8 : 16
    chip.style.backgroundColor = `color-mix(in srgb, ${base} ${fill}%, var(--popover))`
    const emoji = document.createElement('span')
    emoji.style.fontSize = '13px'
    emoji.style.lineHeight = '1'
    emoji.textContent = icon.emoji
    chip.appendChild(emoji)
    return chip
  }

  const isNeutral = color === DEFAULT_REPO_BADGE_COLOR
  if (!isNeutral) {
    chip.style.backgroundColor = `color-mix(in srgb, ${color} 16%, var(--popover))`
    chip.style.color = color
  }
  const svg = renderLucideIconSvg(getRepoLucideIcon(icon.name), 13)
  if (svg) {
    chip.appendChild(svg)
  }
  return chip
}

export function formatDragPreviewLabel(spec: SidebarDragPreviewLabelSpec): string {
  if (spec.kind === 'single') {
    return spec.title
  }
  switch (spec.noun) {
    case 'bot':
      return translate('sidebar.dragPreview.bots', '{{count}} bots', {
        count: spec.count,
        defaultValue_one: '{{count}} bot',
        defaultValue_other: '{{count}} bots'
      })
    case 'group':
      return translate('sidebar.dragPreview.groups', '{{count}} groups', {
        count: spec.count,
        defaultValue_one: '{{count}} group',
        defaultValue_other: '{{count}} groups'
      })
    case 'workspace':
      return translate('sidebar.dragPreview.workspaces', '{{count}} workspaces', {
        count: spec.count,
        defaultValue_one: '{{count}} workspace',
        defaultValue_other: '{{count}} workspaces'
      })
    case 'item':
      return translate('sidebar.dragPreview.items', '{{count}} items', {
        count: spec.count,
        defaultValue_one: '{{count}} item',
        defaultValue_other: '{{count}} items'
      })
  }
}

export function populateSidebarDragPreviewPill(args: {
  preview: HTMLElement
  sourceRow: HTMLElement
  pill: SidebarDragPreviewPillSpec
  cloneSource: (source: HTMLElement) => HTMLElement
}): void {
  const { preview, sourceRow, pill, cloneSource } = args
  preview.setAttribute(POINTER_DRAG_PILL_ATTR, 'true')

  const avatars = document.createElement('span')
  avatars.setAttribute(POINTER_DRAG_PILL_AVATARS_ATTR, 'true')
  const maxFaces = pill.totalCount <= 1 ? 1 : MAX_SIDEBAR_DRAG_PREVIEW_FACES
  if (pill.kind === 'bot-entries') {
    selectDragPreviewEntries(pill.pressed, pill.selected, maxFaces).forEach((entry, index) => {
      avatars.appendChild(buildBotOrGroupAvatar(entry, index, cloneSource))
    })
  } else {
    selectDragPreviewEntries(pill.pressed, pill.selected, maxFaces).forEach((entry, index) => {
      avatars.appendChild(buildWorkspaceProjectBadge(entry.data, index))
    })
  }

  const labelEntries =
    pill.kind === 'bot-entries' && pill.labelEntries && pill.labelEntries.length > 0
      ? pill.labelEntries
      : pill.selected.length > 0
        ? pill.selected
        : [pill.pressed]
  const labelSpec = resolveDragPreviewLabel({
    entries: labelEntries,
    totalCount: pill.totalCount,
    singleTitle: extractSidebarRowTitle(sourceRow)
  })

  const label = document.createElement('span')
  label.setAttribute(POINTER_DRAG_PILL_LABEL_ATTR, 'true')
  label.textContent = formatDragPreviewLabel(labelSpec)
  preview.append(avatars, label)
}
