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
  type SidebarDragPreviewLabelSpec,
  type WorkspaceDragPreviewBadge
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
      totalCount: number
    }
  | {
      kind: 'workspaces'
      pressed: SidebarDragPreviewEntry<WorkspaceDragPreviewBadge>
      selected: readonly SidebarDragPreviewEntry<WorkspaceDragPreviewBadge>[]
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

function createSvgIcon(
  size: number,
  build: (ns: string, svg: SVGSVGElement) => void
): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  build(ns, svg)
  return svg
}

function createHouseIconSvg(size = 13): SVGSVGElement {
  return createSvgIcon(size, (ns, svg) => {
    const p1 = document.createElementNS(ns, 'path')
    p1.setAttribute('d', 'M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8')
    const p2 = document.createElementNS(ns, 'path')
    p2.setAttribute(
      'd',
      'M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'
    )
    svg.append(p1, p2)
  })
}

function createFolderIconSvg(size = 13): SVGSVGElement {
  return createSvgIcon(size, (ns, svg) => {
    const p = document.createElementNS(ns, 'path')
    p.setAttribute(
      'd',
      'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z'
    )
    svg.append(p)
  })
}

function createUsersIconSvg(size = 12): SVGSVGElement {
  return createSvgIcon(size, (ns, svg) => {
    const p1 = document.createElementNS(ns, 'path')
    p1.setAttribute('d', 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2')
    const c1 = document.createElementNS(ns, 'circle')
    c1.setAttribute('cx', '9')
    c1.setAttribute('cy', '7')
    c1.setAttribute('r', '4')
    const p2 = document.createElementNS(ns, 'path')
    p2.setAttribute('d', 'M22 21v-2a4 4 0 0 0-3-3.87')
    const p3 = document.createElementNS(ns, 'path')
    p3.setAttribute('d', 'M16 3.13a4 4 0 0 1 0 7.75')
    svg.append(p1, c1, p2, p3)
  })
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
  const clone = cloneSource(faces)
  const scale = targetSizePx / 32
  clone.style.position = 'absolute'
  clone.style.left = `${insetPx}px`
  clone.style.top = `${insetPx}px`
  clone.style.width = '32px'
  clone.style.height = '32px'
  clone.style.transform = `scale(${scale})`
  clone.style.transformOrigin = 'top left'
  return clone
}

function buildBotOrGroupAvatar(
  entry: SidebarDragPreviewEntry<HTMLElement>,
  index: number,
  isSingle: boolean,
  cloneSource: (source: HTMLElement) => HTMLElement
): HTMLElement {
  const chip = document.createElement('span')
  chip.setAttribute(POINTER_DRAG_PILL_AVATAR_ATTR, 'true')
  chip.setAttribute('data-pill-avatar-index', String(index))
  chip.style.zIndex = String(MAX_SIDEBAR_DRAG_PREVIEW_FACES - index)

  if (entry.kind === 'group') {
    const size = isSingle ? 24 : 20
    const inset = isSingle ? 0 : 1
    const scaled = cloneScaledGroupFaces(entry.data, size, inset, cloneSource)
    if (scaled) {
      chip.setAttribute(
        isSingle ? 'data-pill-avatar-group' : 'data-pill-avatar-group-mixed',
        'true'
      )
      chip.appendChild(scaled)
      return chip
    }
    chip.appendChild(createUsersIconSvg(12))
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
  chip.appendChild(icon.name === 'House' ? createHouseIconSvg(13) : createFolderIconSvg(13))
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
  const isSingle = pill.totalCount <= 1

  let labelSpec: SidebarDragPreviewLabelSpec
  if (pill.kind === 'bot-entries') {
    const visible = selectDragPreviewEntries(
      pill.pressed,
      pill.selected,
      isSingle ? 1 : MAX_SIDEBAR_DRAG_PREVIEW_FACES
    )
    visible.forEach((entry, index) => {
      avatars.appendChild(buildBotOrGroupAvatar(entry, index, isSingle, cloneSource))
    })
    labelSpec = resolveDragPreviewLabel({
      entries: pill.selected.length > 0 ? pill.selected : [pill.pressed],
      totalCount: pill.totalCount,
      singleTitle: extractSidebarRowTitle(sourceRow)
    })
  } else {
    const visible = selectDragPreviewEntries(
      pill.pressed,
      pill.selected,
      isSingle ? 1 : MAX_SIDEBAR_DRAG_PREVIEW_FACES
    )
    visible.forEach((entry, index) => {
      avatars.appendChild(buildWorkspaceProjectBadge(entry.data.appearance, index))
    })
    labelSpec = resolveDragPreviewLabel({
      entries: pill.selected.length > 0 ? pill.selected : [pill.pressed],
      totalCount: pill.totalCount,
      singleTitle: extractSidebarRowTitle(sourceRow)
    })
  }

  const label = document.createElement('span')
  label.setAttribute(POINTER_DRAG_PILL_LABEL_ATTR, 'true')
  label.textContent = formatDragPreviewLabel(labelSpec)
  preview.append(avatars, label)
}
