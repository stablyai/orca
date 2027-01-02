import { describe, expect, it } from 'vitest'
import {
  parseRightSidebarWidthByPanel,
  parseWindowChromeUIState
} from '#shared/ui-chrome/window-chrome-ui-state-parse'
import {
  changedRightSidebarPanelWidths,
  panelWidthsChangedSinceBaseline,
  panelWidthsForWrite
} from '@/web/preload-api/preferences/web-new-host-ui-keys'
import { clampRightSidebarPanelWidth, selectRightSidebarPanelWidth } from './right-sidebar-width'
import {
  changedPanelWidthKeys,
  deferPanelWidthsWhileInFlight,
  panelWidthWriteWaitsForSettlement,
  reconcilePersistedPanelWidths,
  reconciledPanelWidthsKeepingReference
} from '@/store/slices/ui/persisted-ui-write-baseline'
import { createUiPersistenceActions } from '@/store/slices/ui/ui-slice-persistence-actions'

describe('selectRightSidebarPanelWidth', () => {
  it('keeps Bot Home and File Explorer widths apart', () => {
    const state = {
      rightSidebarWidth: 280,
      rightSidebarWidthByPanel: { 'bot-activity': 520, explorer: 260 }
    }
    expect(selectRightSidebarPanelWidth(state, 'bot-activity')).toBe(520)
    expect(selectRightSidebarPanelWidth(state, 'explorer')).toBe(260)
  })

  it('falls back to the shared width for a panel never sized', () => {
    expect(selectRightSidebarPanelWidth({ rightSidebarWidth: 280 }, 'checks')).toBe(280)
    expect(
      selectRightSidebarPanelWidth(
        { rightSidebarWidth: 280, rightSidebarWidthByPanel: {} },
        'checks'
      )
    ).toBe(280)
  })
})

describe('parseRightSidebarWidthByPanel', () => {
  it('clamps stored widths like the shared width and drops malformed entries', () => {
    expect(
      parseRightSidebarWidthByPanel({
        'bot-activity': 520,
        explorer: 10,
        checks: 99999,
        broken: 'wide'
      })
    ).toEqual({ 'bot-activity': 520, explorer: 220, checks: 4000 })
    expect(parseRightSidebarWidthByPanel({ explorer: 'wide' })).toBeUndefined()
    expect(parseRightSidebarWidthByPanel(null)).toBeUndefined()
  })

  it('keeps an explicitly empty record as a secondary-window mask', () => {
    expect(parseRightSidebarWidthByPanel({})).toEqual({})
    expect(
      parseWindowChromeUIState({ rightSidebarWidthByPanel: {} })?.rightSidebarWidthByPanel
    ).toEqual({})
  })

  it('keeps the record on the parsed window chrome state', () => {
    const parsed = parseWindowChromeUIState({
      rightSidebarWidth: 300,
      rightSidebarWidthByPanel: { 'bot-activity': 520 }
    })
    expect(parsed?.rightSidebarWidth).toBe(300)
    expect(parsed?.rightSidebarWidthByPanel).toEqual({ 'bot-activity': 520 })
  })
})

describe('clampRightSidebarPanelWidth', () => {
  it('keeps the minimum and the viewport limit', () => {
    expect(clampRightSidebarPanelWidth(100, 1400, 0)).toBe(220)
    expect(clampRightSidebarPanelWidth(520, 800, 0)).toBe(480)
  })
})

describe('changedRightSidebarPanelWidths', () => {
  it('sends only widths that differ from the write baseline', () => {
    expect(
      changedRightSidebarPanelWidths(
        { explorer: 300, 'bot-activity': 500 },
        { explorer: 300, 'bot-activity': 400 }
      )
    ).toEqual({ 'bot-activity': 500 })
    expect(changedRightSidebarPanelWidths({ explorer: 300 }, { explorer: 300 })).toBeUndefined()
    expect(changedRightSidebarPanelWidths({ explorer: 300 }, undefined)).toEqual({ explorer: 300 })
  })
})

describe('panelWidthsChangedSinceBaseline', () => {
  it('drops cached widths a resize-only write did not change', () => {
    // Web loads Explorer=300, Bot=400; desktop saves Explorer=600; web resizes Bot to 500.
    const cached = { explorer: 300, 'bot-activity': 400 }
    const baseline = { explorer: 300, 'bot-activity': 400 }
    const wire = { rightSidebarWidthByPanel: { ...cached, 'bot-activity': 500 }, uiZoomLevel: 1 }
    const filtered = panelWidthsChangedSinceBaseline(wire, baseline)
    expect(filtered.rightSidebarWidthByPanel).toEqual({ 'bot-activity': 500 })
    expect(filtered.uiZoomLevel).toBe(1)
  })

  it('drops the key when no panel width changed and keeps other fields', () => {
    const filtered = panelWidthsChangedSinceBaseline(
      { rightSidebarWidthByPanel: { explorer: 300 }, uiZoomLevel: 1 },
      { explorer: 300 }
    )
    expect(filtered).toEqual({ uiZoomLevel: 1 })
    expect('rightSidebarWidthByPanel' in filtered).toBe(false)
  })
})

describe('panelWidthsForWrite', () => {
  it('keeps the complete map on desktop writes and filters only paired web clients', () => {
    const write = {
      rightSidebarWidthByPanel: { explorer: 300, 'bot-activity': 500 },
      uiZoomLevel: 1
    }
    const baseline = { explorer: 300, 'bot-activity': 400 }
    expect(panelWidthsForWrite(write, baseline, false)).toBe(write)
    expect(panelWidthsForWrite(write, baseline, true)).toEqual({
      rightSidebarWidthByPanel: { 'bot-activity': 500 },
      uiZoomLevel: 1
    })
  })
})

describe('panelWidthWriteWaitsForSettlement', () => {
  it('defers a paired web panel-width delta until the in-flight width write settles', () => {
    const widthChange = { rightSidebarWidthByPanel: { explorer: 300, 'bot-activity': 500 } }
    expect(
      panelWidthWriteWaitsForSettlement(widthChange, { rightSidebarWidthByPanel: 1 }, true)
    ).toBe(true)
    expect(panelWidthWriteWaitsForSettlement(widthChange, {}, true)).toBe(false)
    expect(
      panelWidthWriteWaitsForSettlement(widthChange, { rightSidebarWidthByPanel: 1 }, false)
    ).toBe(false)
    expect(
      panelWidthWriteWaitsForSettlement(
        { acknowledgedAgentsByPaneKey: { pane: 1 } },
        { rightSidebarWidthByPanel: 1 },
        true
      )
    ).toBe(false)
  })
})

describe('deferPanelWidthsWhileInFlight', () => {
  it('holds back only the widths while a width write is in flight, keeping unrelated fields', () => {
    const mixed = {
      rightSidebarWidthByPanel: { explorer: 300, 'bot-activity': 500 },
      sidebarOpen: true
    }
    const deferred = deferPanelWidthsWhileInFlight(mixed, { rightSidebarWidthByPanel: 1 }, true)
    expect(deferred.deferred).toBe(true)
    expect(deferred.changed).toEqual({ sidebarOpen: true })
    expect(mixed.rightSidebarWidthByPanel).toEqual({ explorer: 300, 'bot-activity': 500 })

    const widthsOnly = deferPanelWidthsWhileInFlight(
      { rightSidebarWidthByPanel: { explorer: 300 } },
      { rightSidebarWidthByPanel: 1 },
      true
    )
    expect(widthsOnly).toEqual({ changed: {}, deferred: true })

    const otherField = { sidebarOpen: true }
    const untouched = deferPanelWidthsWhileInFlight(
      otherField,
      { rightSidebarWidthByPanel: 1 },
      true
    )
    expect(untouched.deferred).toBe(false)
    expect(untouched.changed).toBe(otherField)

    const desktop = deferPanelWidthsWhileInFlight(mixed, { rightSidebarWidthByPanel: 1 }, false)
    expect(desktop.deferred).toBe(false)
    expect(desktop.changed).toBe(mixed)
  })
})

describe('changedPanelWidthKeys', () => {
  it('names the panels a write changes, including a panel dropped or flipped back', () => {
    expect(
      changedPanelWidthKeys(
        { explorer: 300, 'bot-activity': 500 },
        { explorer: 300, 'bot-activity': 400 }
      )
    ).toEqual(['bot-activity'])
    expect(changedPanelWidthKeys({ explorer: 300 }, { explorer: 300 })).toEqual([])
    expect(changedPanelWidthKeys({}, { explorer: 300 })).toEqual(['explorer'])
  })
})

describe('reconcilePersistedPanelWidths', () => {
  it('keeps a web client width for the panel desktop is not editing', () => {
    // Explorer=300, Bot=400; desktop resizes Bot to 500; web saves Explorer=600.
    expect(
      reconcilePersistedPanelWidths(
        { explorer: 600, 'bot-activity': 400 },
        { explorer: 300, 'bot-activity': 500 },
        { explorer: 300, 'bot-activity': 400 },
        {}
      )
    ).toEqual({ explorer: 600, 'bot-activity': 500 })
  })

  it('keeps an in-flight panel the user flipped back to its old width', () => {
    expect(
      reconcilePersistedPanelWidths(
        { explorer: 600, 'bot-activity': 500 },
        { explorer: 300, 'bot-activity': 400 },
        { explorer: 300, 'bot-activity': 400 },
        { 'bot-activity': 1 }
      )
    ).toEqual({ explorer: 600, 'bot-activity': 400 })
  })

  it('takes the incoming value for panels neither edited locally nor in flight', () => {
    expect(
      reconcilePersistedPanelWidths(
        { explorer: 600, 'bot-activity': 450 },
        { explorer: 300, 'bot-activity': 400 },
        { explorer: 300, 'bot-activity': 400 },
        {}
      )
    ).toEqual({ explorer: 600, 'bot-activity': 450 })
  })
})

describe('reconciledPanelWidthsKeepingReference', () => {
  it('keeps the current map reference when a sync changes no reconciled value', () => {
    const current = { 'bot-activity': 500, explorer: 300 }
    // Incoming still says Bot=400; the local unsaved Bot=500 wins, reproducing the current map.
    expect(
      reconciledPanelWidthsKeepingReference(
        { 'bot-activity': 400, explorer: 300 },
        { 'bot-activity': 500, explorer: 300 },
        { 'bot-activity': 400, explorer: 300 },
        {},
        current
      )
    ).toBe(current)
  })

  it('returns a new map when reconciliation takes an untouched incoming panel', () => {
    const current = { explorer: 300 }
    const reconciled = reconciledPanelWidthsKeepingReference(
      { explorer: 600 },
      { explorer: 300 },
      { explorer: 300 },
      {},
      current
    )
    expect(reconciled).toEqual({ explorer: 600 })
    expect(reconciled).not.toBe(current)
  })
})

describe('in-flight panel widths', () => {
  it('recomputes the delta against the settled baseline instead of an unsettled one', () => {
    // Explorer=300, Bot=400. A paired web client sends Explorer=350, then restores Explorer=300
    // and resizes Bot=500 before the acknowledgement arrives.
    const store: Record<string, unknown> = {}
    type Args = Parameters<typeof createUiPersistenceActions>
    const actions = createUiPersistenceActions(
      ((partial: unknown) => {
        const next =
          typeof partial === 'function'
            ? (partial as unknown as (s: Record<string, unknown>) => Record<string, unknown>)(store)
            : partial
        Object.assign(store, next)
      }) as unknown as Args[0],
      (() => store) as unknown as Args[1]
    )
    Object.assign(store, actions)
    const noteStarted = actions.notePersistedUIWriteStarted!
    const noteSettled = actions.notePersistedUIWriteSettled!
    store.persistedUIWriteBaseline = {
      rightSidebarWidthByPanel: { explorer: 300, 'bot-activity': 400 }
    }
    noteStarted(['rightSidebarWidthByPanel'], ['explorer'])
    expect(store.persistedUIWriteInFlightCounts).toEqual({ rightSidebarWidthByPanel: 1 })
    expect(store.persistedUIWriteInFlightPanelWidths).toEqual({ explorer: 1 })

    const next = { explorer: 300, 'bot-activity': 500 }
    expect(
      panelWidthWriteWaitsForSettlement(
        { rightSidebarWidthByPanel: next },
        store.persistedUIWriteInFlightCounts as never,
        true
      )
    ).toBe(true)

    noteSettled(
      ['rightSidebarWidthByPanel'],
      { rightSidebarWidthByPanel: { explorer: 350, 'bot-activity': 400 } },
      {
        sentAtGeneration: store.persistedUIWriteBaselineGeneration as number,
        panelWidths: ['explorer']
      }
    )
    expect(store.persistedUIWriteInFlightCounts).toEqual({})
    expect(store.persistedUIWriteInFlightPanelWidths).toEqual({})
    const settled = (
      store.persistedUIWriteBaseline as { rightSidebarWidthByPanel: Record<string, number> }
    ).rightSidebarWidthByPanel
    expect(settled).toEqual({ explorer: 350, 'bot-activity': 400 })

    expect(changedPanelWidthKeys(next, settled).sort()).toEqual(['bot-activity', 'explorer'])
    expect(panelWidthsChangedSinceBaseline({ rightSidebarWidthByPanel: next }, settled)).toEqual({
      rightSidebarWidthByPanel: { explorer: 300, 'bot-activity': 500 }
    })
  })
})
