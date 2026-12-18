// Runtime readers for `prefs` props (wire: TspPrefsProps): pages, sections, rows and their typed controls.
import type { TspPropBag } from '../../../../../shared/tsp/tsp-document-contract'
import {
  isTspRecord,
  readArray,
  readBoolean,
  readNumber,
  readRecord,
  readString,
  readStringArray
} from '../../../../../shared/tsp/tsp-prop-readers'

export type TspPrefsOption = { value: string; label: string; detail?: string }

export type TspPrefsControl =
  | { k: 'switch'; on: boolean }
  | {
      k: 'choice'
      value: string
      options: readonly TspPrefsOption[]
      style: 'auto' | 'segmented' | 'menu'
      mono: boolean
    }
  | {
      k: 'number'
      value: number
      min?: number
      max?: number
      step: number
      unit?: string
      labels: Readonly<Record<string, unknown>>
    }
  | { k: 'text'; value: string; placeholder?: string; secret: boolean; mono: boolean }
  | { k: 'keys'; keys: readonly (readonly string[])[] }
  | { k: 'multi'; values: readonly string[]; options: readonly TspPrefsOption[] }
  | { k: 'action'; label: string; act: string }

export type TspPrefsRow = {
  id: string
  label: string
  hint?: string
  warning?: string
  changed: boolean
  defaultLabel?: string
  disabled?: string
  control: TspPrefsControl
}

export type TspPrefsSection = { id: string; title: string; page?: string; rows: TspPrefsRow[] }

export type TspPrefsPage = {
  id: string
  label: string
  icon?: string
  changed?: number
  group?: string
  disabled?: string
}

export type TspPrefsEditing = { row: string; draft?: string; cursor?: number; option?: string }

function records(props: TspPropBag, key: string): Readonly<Record<string, unknown>>[] {
  return readArray(props, key).filter(isTspRecord)
}

function readOptions(props: TspPropBag): TspPrefsOption[] {
  return records(props, 'options').flatMap((option) => {
    const value = readString(option, 'value')
    return value === undefined
      ? []
      : [
          {
            value,
            label: readString(option, 'label') ?? value,
            detail: readString(option, 'detail')
          }
        ]
  })
}

function readControl(raw: TspPropBag | undefined): TspPrefsControl | undefined {
  if (!raw) {
    return undefined
  }
  switch (readString(raw, 'k')) {
    case 'switch':
      return { k: 'switch', on: readBoolean(raw, 'on') === true }
    case 'choice': {
      const style = readString(raw, 'style')
      return {
        k: 'choice',
        value: readString(raw, 'value') ?? '',
        options: readOptions(raw),
        style: style === 'segmented' || style === 'menu' ? style : 'auto',
        mono: readBoolean(raw, 'mono') === true
      }
    }
    case 'number':
      return {
        k: 'number',
        value: readNumber(raw, 'value') ?? 0,
        min: readNumber(raw, 'min'),
        max: readNumber(raw, 'max'),
        step: readNumber(raw, 'step') ?? 1,
        unit: readString(raw, 'unit'),
        labels: readRecord(raw, 'labels') ?? {}
      }
    case 'text':
      return {
        k: 'text',
        value: readString(raw, 'value') ?? '',
        placeholder: readString(raw, 'placeholder'),
        secret: readBoolean(raw, 'secret') === true,
        mono: readBoolean(raw, 'mono') === true
      }
    case 'keys':
      return {
        k: 'keys',
        keys: readArray(raw, 'keys')
          .filter(Array.isArray)
          .map((chord: unknown[]) => chord.filter((key): key is string => typeof key === 'string'))
      }
    case 'multi':
      return { k: 'multi', values: readStringArray(raw, 'values'), options: readOptions(raw) }
    case 'action': {
      const act = readString(raw, 'act')
      return act ? { k: 'action', act, label: readString(raw, 'label') ?? act } : undefined
    }
    case undefined:
    default:
      return undefined
  }
}

export function readTspPrefsSections(props: TspPropBag): TspPrefsSection[] {
  return records(props, 'sections').flatMap((section) => {
    const id = readString(section, 'id')
    if (id === undefined) {
      return []
    }
    const rows = records(section, 'rows').flatMap((row): TspPrefsRow[] => {
      const rowId = readString(row, 'id')
      const control = readControl(readRecord(row, 'control'))
      return rowId === undefined || !control
        ? []
        : [
            {
              id: rowId,
              label: readString(row, 'label') ?? rowId,
              hint: readString(row, 'hint'),
              warning: readString(row, 'warning'),
              changed: readBoolean(row, 'changed') === true,
              defaultLabel: readString(row, 'defaultLabel'),
              disabled: readString(row, 'disabled'),
              control
            }
          ]
    })
    return [
      { id, title: readString(section, 'title') ?? '', page: readString(section, 'page'), rows }
    ]
  })
}

export function readTspPrefsPages(props: TspPropBag): TspPrefsPage[] {
  return records(props, 'pages').flatMap((page) => {
    const id = readString(page, 'id')
    return id === undefined
      ? []
      : [
          {
            id,
            label: readString(page, 'label') ?? id,
            icon: readString(page, 'icon'),
            changed: readNumber(page, 'changed'),
            group: readString(page, 'group'),
            disabled: readString(page, 'disabled')
          }
        ]
  })
}

export function readTspPrefsEditing(props: TspPropBag): TspPrefsEditing | undefined {
  const editing = readRecord(props, 'editing')
  const row = editing ? readString(editing, 'row') : undefined
  return editing && row
    ? {
        row,
        draft: readString(editing, 'draft'),
        cursor: readNumber(editing, 'cursor'),
        option: readString(editing, 'option')
      }
    : undefined
}
