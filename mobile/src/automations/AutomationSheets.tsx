// The pickers and confirms an agent's automation rows and editor open. They render beside the
// drawer that holds those rows (a drawer drawn inside another lands inside its content), so the
// rows ask for one and the drawer's owner draws it.
import { useState } from 'react'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { PickerModal, type PickerOption } from '../components/sheets/PickerModal'
import { TextInputModal } from '../components/sheets/TextInputModal'

type AutomationSheet =
  | {
      kind: 'picker'
      title: string
      options: PickerOption[]
      selected: string
      onSelect: (value: string) => void
      searchable?: boolean
    }
  | {
      kind: 'text'
      title: string
      value: string
      placeholder?: string
      onSubmit: (value: string) => void
    }
  | {
      kind: 'confirm'
      title: string
      message: string
      confirmLabel: string
      cancelLabel?: string
      destructive?: boolean
      onConfirm: () => void
    }

export type PresentAutomationSheet = (sheet: AutomationSheet) => void

/** The sheet an owner holds for its rows: open one, and close only the one that closed. */
export function useAutomationSheet() {
  const [open, present] = useState<AutomationSheet | null>(null)
  const picker = open?.kind === 'picker' ? open : null
  const text = open?.kind === 'text' ? open : null
  const confirm = open?.kind === 'confirm' ? open : null
  const close = (closed: AutomationSheet | null) =>
    present((current) => (current === closed ? null : current))
  const host = (
    <>
      <PickerModal
        visible={picker !== null}
        title={picker?.title ?? ''}
        options={picker?.options ?? []}
        selected={picker?.selected ?? ''}
        onSelect={(value) => picker?.onSelect(value)}
        onClose={() => close(picker)}
        searchable={picker?.searchable}
      />
      <TextInputModal
        visible={text !== null}
        title={text?.title ?? ''}
        defaultValue={text?.value ?? ''}
        placeholder={text?.placeholder}
        allowEmpty
        onSubmit={(value) => {
          text?.onSubmit(value)
          close(text)
        }}
        onCancel={() => close(text)}
      />
      <ConfirmModal
        visible={confirm !== null}
        title={confirm?.title ?? ''}
        message={confirm?.message ?? ''}
        confirmLabel={confirm?.confirmLabel ?? ''}
        cancelLabel={confirm?.cancelLabel}
        destructive={confirm?.destructive}
        onCancel={() => close(confirm)}
        onConfirm={() => confirm?.onConfirm()}
      />
    </>
  )
  return { present, host }
}
