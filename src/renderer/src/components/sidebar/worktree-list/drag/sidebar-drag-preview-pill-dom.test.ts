// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { DEFAULT_REPO_BADGE_COLOR } from '../../../../../../shared/repository/appearance/repo-badge-color'
import type { RepoMarkAppearance } from '../../../../../../shared/repository/appearance/repo-mark-appearance'
import { populateSidebarDragPreviewPill } from './sidebar-drag-preview-pill-dom'

function makeRow(title: string): HTMLElement {
  const row = document.createElement('div')
  const titleEl = document.createElement('span')
  titleEl.setAttribute('data-worktree-title-inline-rename', 'true')
  titleEl.textContent = title
  row.appendChild(titleEl)
  return row
}

describe('populateSidebarDragPreviewPill', () => {
  it('derives mixed bot+group pill counts from full selection kinds even when the group row is offscreen', () => {
    const botA = makeRow('Disk Space')
    const botB = makeRow('Release Notes')
    const preview = document.createElement('div')

    populateSidebarDragPreviewPill({
      preview,
      sourceRow: botA,
      cloneSource: (el) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cloneNode preserves HTMLElement.
        return el.cloneNode(true) as HTMLElement
      },
      pill: {
        kind: 'bot-entries',
        pressed: { id: 'local/bot-a', kind: 'bot', data: botA },
        // Only bot rows are mounted in the DOM; the selected group row is scrolled offscreen.
        selected: [
          { id: 'local/bot-a', kind: 'bot', data: botA },
          { id: 'local/bot-b', kind: 'bot', data: botB }
        ],
        labelEntries: [{ kind: 'bot' }, { kind: 'bot' }, { kind: 'group' }],
        totalCount: 3
      }
    })

    expect(preview.querySelector('[data-worktree-sidebar-drag-pill-label]')?.textContent).toBe(
      '3 items'
    )
  })

  it('renders custom Lucide project icons via getRepoLucideIcon instead of falling back to Folder', () => {
    const sourceRow = makeRow('main')
    const renderIconClass = (iconName: string): string => {
      const preview = document.createElement('div')
      const appearance: RepoMarkAppearance = {
        icon: { type: 'lucide', name: iconName },
        color: DEFAULT_REPO_BADGE_COLOR
      }
      populateSidebarDragPreviewPill({
        preview,
        sourceRow,
        cloneSource: (el) => {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cloneNode preserves HTMLElement.
          return el.cloneNode(true) as HTMLElement
        },
        pill: {
          kind: 'workspaces',
          pressed: { id: 'wt-1', kind: 'workspace', projectKey: 'local\0repo-1', data: appearance },
          selected: [
            { id: 'wt-1', kind: 'workspace', projectKey: 'local\0repo-1', data: appearance }
          ],
          totalCount: 1
        }
      })
      return preview.querySelector('svg')?.getAttribute('class') ?? ''
    }

    expect(renderIconClass('Rocket')).toContain('lucide-rocket')
    expect(renderIconClass('Database')).toContain('lucide-database')
    expect(renderIconClass('House')).toContain('lucide-house')
    expect(renderIconClass('UnknownCustomIcon')).toContain('lucide-folder')
  })
})
