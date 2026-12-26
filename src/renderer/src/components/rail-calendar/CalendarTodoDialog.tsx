import React, { useEffect, useRef, useState } from 'react'
import { Bell, Clock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItemSlot } from '@/components/ui/radio-group'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  addDaysToDateKey,
  computeNextMinuteReminderTarget,
  type CalendarTodoDraft,
  type CalendarTodoItem,
  type CalendarTodoPriority
} from './calendar-todo-model'

type CalendarTodoDialogProps = {
  open: boolean
  mode: 'create' | 'edit'
  initialDate: string
  editingTodo: CalendarTodoItem | null
  todayKey: string
  onOpenChange: (open: boolean) => void
  onSubmit: (draft: CalendarTodoDraft) => boolean
}

function CalendarTodoScheduleFields({
  date,
  todayKey,
  reminderTime,
  onChangeDate,
  onChangeReminderTime,
  onSetInOneMinute
}: {
  date: string
  todayKey: string
  reminderTime: string
  onChangeDate: (value: string) => void
  onChangeReminderTime: (value: string) => void
  onSetInOneMinute: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="grid grid-cols-2 gap-3">
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="calendar-todo-date">{t('railCalendar.form.date', 'Date')}</Label>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onChangeDate(todayKey)}
              className="text-2xs text-cal-text-sub transition-colors hover:text-cal-accent"
            >
              {t('railCalendar.quickDate.today', 'Today')}
            </button>
            <span className="text-2xs text-cal-text-sub/50">·</span>
            <button
              type="button"
              onClick={() => onChangeDate(addDaysToDateKey(todayKey, 1))}
              className="text-2xs text-cal-text-sub transition-colors hover:text-cal-accent"
            >
              {t('railCalendar.quickDate.tomorrow', 'Tomorrow')}
            </button>
          </div>
        </div>
        <Input
          id="calendar-todo-date"
          data-testid="calendar-todo-date-input"
          type="date"
          value={date}
          onChange={(event) => onChangeDate(event.target.value)}
        />
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1">
            <Bell className="size-3 text-muted-foreground" />
            <Label htmlFor="calendar-todo-reminder">
              {t('railCalendar.form.reminderTime', 'Reminder')}
            </Label>
          </span>
          <button
            type="button"
            data-testid="calendar-todo-in-1-min-btn"
            onClick={onSetInOneMinute}
            className="inline-flex items-center gap-0.5 text-2xs text-cal-text-sub transition-colors hover:text-cal-accent"
          >
            <Clock className="size-3" />
            {t('railCalendar.form.inOneMinute', '+1 min')}
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          <Input
            id="calendar-todo-reminder"
            data-testid="calendar-todo-reminder-input"
            type="time"
            value={reminderTime}
            onChange={(event) => onChangeReminderTime(event.target.value)}
            className="flex-1"
          />
          {reminderTime ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => onChangeReminderTime('')}
            >
              {t('railCalendar.form.clearTime', 'Clear')}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function CalendarTodoPeopleFields({
  assigner,
  handler,
  defaultSelf,
  onChangeAssigner,
  onChangeHandler
}: {
  assigner: string
  handler: string
  defaultSelf: string
  onChangeAssigner: (value: string) => void
  onChangeHandler: (value: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="grid grid-cols-2 gap-3">
      <div className="space-y-1.5">
        <Label htmlFor="calendar-todo-assigner">
          {t('railCalendar.form.assigner', 'Assigned by')}
        </Label>
        <Input
          id="calendar-todo-assigner"
          data-testid="calendar-todo-assigner-input"
          value={assigner}
          onChange={(event) => onChangeAssigner(event.target.value)}
          placeholder={defaultSelf}
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="calendar-todo-handler">{t('railCalendar.form.handler', 'Assignee')}</Label>
        <Input
          id="calendar-todo-handler"
          data-testid="calendar-todo-handler-input"
          value={handler}
          onChange={(event) => onChangeHandler(event.target.value)}
          placeholder={defaultSelf}
        />
      </div>
    </div>
  )
}

function isCalendarTodoPriority(value: string): value is CalendarTodoPriority {
  return value === 'high' || value === 'medium' || value === 'low'
}

function CalendarTodoPriorityField({
  priority,
  onChangePriority
}: {
  priority: CalendarTodoPriority
  onChangePriority: (value: CalendarTodoPriority) => void
}): React.JSX.Element {
  const t = useTranslate()
  const priorityOptions: { value: CalendarTodoPriority; label: string }[] = [
    { value: 'high', label: t('railCalendar.priority.high', 'High priority') },
    { value: 'medium', label: t('railCalendar.priority.medium', 'Medium priority') },
    { value: 'low', label: t('railCalendar.priority.low', 'Low priority') }
  ]
  return (
    <div className="space-y-1.5">
      <Label id="calendar-todo-priority-label">{t('railCalendar.form.priority', 'Priority')}</Label>
      <RadioGroup
        value={priority}
        onValueChange={(value) => {
          if (isCalendarTodoPriority(value)) {
            onChangePriority(value)
          }
        }}
        aria-labelledby="calendar-todo-priority-label"
        className="grid-cols-3"
      >
        {priorityOptions.map((option) => {
          const selected = priority === option.value
          return (
            <RadioGroupItemSlot key={option.value} value={option.value}>
              <button
                type="button"
                data-testid={`calendar-priority-${option.value}`}
                className={cn(
                  'rounded-md border px-3 py-1.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-cal-selected-ring',
                  selected
                    ? 'border-cal-selected-ring bg-cal-selected-bg font-semibold text-cal-accent shadow-xs'
                    : 'border-cal-border bg-cal-surface text-cal-text-sub hover:border-cal-selected-ring hover:bg-cal-selected-bg hover:text-cal-text'
                )}
              >
                {option.label}
              </button>
            </RadioGroupItemSlot>
          )
        })}
      </RadioGroup>
    </div>
  )
}

export function CalendarTodoDialog({
  open,
  mode,
  initialDate,
  editingTodo,
  todayKey,
  onOpenChange,
  onSubmit
}: CalendarTodoDialogProps): React.JSX.Element {
  const t = useTranslate()
  const defaultSelf = t('railCalendar.defaultPerson', 'Self')
  const titleInputRef = useRef<HTMLInputElement | null>(null)
  const [title, setTitle] = useState('')
  const [date, setDate] = useState(initialDate)
  const [reminderTime, setReminderTime] = useState('')
  const [assigner, setAssigner] = useState(defaultSelf)
  const [handler, setHandler] = useState(defaultSelf)
  const [priority, setPriority] = useState<CalendarTodoPriority>('medium')
  const [notes, setNotes] = useState('')
  const [showError, setShowError] = useState(false)
  const [saveError, setSaveError] = useState(false)

  useEffect(() => {
    if (!open) {
      return
    }
    if (mode === 'edit' && editingTodo) {
      setTitle(editingTodo.title)
      setDate(editingTodo.date)
      setReminderTime(editingTodo.reminderTime ?? '')
      setAssigner(editingTodo.assigner || defaultSelf)
      setHandler(editingTodo.handler || defaultSelf)
      setPriority(editingTodo.priority)
      setNotes(editingTodo.notes)
    } else {
      setTitle('')
      setDate(initialDate)
      setReminderTime('')
      setAssigner(defaultSelf)
      setHandler(defaultSelf)
      setPriority('medium')
      setNotes('')
    }
    setShowError(false)
    setSaveError(false)
    const frame = requestAnimationFrame(() => titleInputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [open, mode, editingTodo, initialDate, defaultSelf])

  const handleSetInOneMinute = (): void => {
    const nextMinute = computeNextMinuteReminderTarget()
    setDate(nextMinute.date)
    setReminderTime(nextMinute.reminderTime)
  }

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!title.trim()) {
      setShowError(true)
      titleInputRef.current?.focus()
      return
    }
    const saved = onSubmit({
      title: title.trim(),
      date: date || todayKey,
      reminderTime: reminderTime.trim() ? reminderTime.trim() : null,
      assigner: assigner.trim() || defaultSelf,
      handler: handler.trim() || defaultSelf,
      priority,
      notes
    })
    if (!saved) {
      setSaveError(true)
      return
    }
    setSaveError(false)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent scrollable data-testid="calendar-todo-dialog" className="sm:max-w-[500px]">
        <form onSubmit={handleSubmit} className="cal-sky-surface space-y-4">
          <DialogHeader>
            <DialogTitle>
              {mode === 'edit'
                ? t('railCalendar.dialog.editTitle', 'Edit to-do')
                : t('railCalendar.dialog.createTitle', 'New personal to-do')}
            </DialogTitle>
            <DialogDescription>
              {t(
                'railCalendar.dialog.description',
                'Saved locally on this device. Optional reminders trigger a local desktop notification.'
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3.5">
            <div className="space-y-1.5">
              <Label htmlFor="calendar-todo-title">{t('railCalendar.form.title', 'Title')}</Label>
              <Input
                ref={titleInputRef}
                id="calendar-todo-title"
                data-testid="calendar-todo-title-input"
                value={title}
                onChange={(event) => {
                  setTitle(event.target.value)
                  if (showError) {
                    setShowError(false)
                  }
                }}
                aria-invalid={showError ? true : undefined}
                placeholder={t('railCalendar.form.titlePlaceholder', 'What needs to be done?')}
              />
              {showError ? (
                <p className="text-xs text-destructive">
                  {t('railCalendar.form.titleRequired', 'Please enter a title.')}
                </p>
              ) : null}
            </div>

            <CalendarTodoScheduleFields
              date={date}
              todayKey={todayKey}
              reminderTime={reminderTime}
              onChangeDate={setDate}
              onChangeReminderTime={setReminderTime}
              onSetInOneMinute={handleSetInOneMinute}
            />

            <CalendarTodoPeopleFields
              assigner={assigner}
              handler={handler}
              defaultSelf={defaultSelf}
              onChangeAssigner={setAssigner}
              onChangeHandler={setHandler}
            />

            <CalendarTodoPriorityField priority={priority} onChangePriority={setPriority} />

            <div className="space-y-1.5">
              <Label htmlFor="calendar-todo-notes">
                {t('railCalendar.form.notes', 'Notes & details')}
              </Label>
              <Textarea
                id="calendar-todo-notes"
                data-testid="calendar-todo-notes-input"
                rows={4}
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                placeholder={t(
                  'railCalendar.form.notesPlaceholder',
                  'Add details or bullet points (one per line for expanded view)...'
                )}
              />
            </div>

            {saveError ? (
              <p role="alert" className="text-xs text-destructive">
                {t(
                  'railCalendar.errors.saveFailed',
                  'Could not save to local storage. Free up browser storage space and try again.'
                )}
              </p>
            ) : null}
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {t('railCalendar.actions.cancel', 'Cancel')}
            </Button>
            <Button type="submit" data-testid="calendar-todo-submit-btn">
              {mode === 'edit'
                ? t('railCalendar.actions.saveChanges', 'Save changes')
                : t('railCalendar.actions.addTodo', 'Add to-do')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
