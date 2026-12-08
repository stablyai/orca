// One of Edit tool's values on a page of its own, as sheets can't open over the bot's drawer: the
// server's name, URL or executable, an argument, or a header or variable with its masked value.
import { useState } from 'react'
import { TextField } from '../../components/composer-input/TextField'
import { useSheetPageTop } from '../../components/nav-bar/sheet-page-scroll'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsNote } from '../../settings/settings-screen-frame'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { SheetHeader } from '../../ui/components/sheet-header'
import { View } from '../../ui/primitives'
import { MobileBotTextButton } from '../MobileBotTextButton'

export type ToolValueField = {
  label: string
  placeholder?: string
  /** A header or variable value: masked until shown, and a saved one never reaches the phone. */
  secret?: boolean
  url?: boolean
  required?: boolean
  maxLength?: number
}

export type ToolValueProblem = { text: string; fix?: { label: string; values: string[] } }

export function MobileBotToolValuePage(props: {
  title: string
  initial: string[]
  fields: (values: string[]) => ToolValueField[]
  /** Why these values can't be kept; Done stays off while there is one. */
  problem?: (values: string[]) => ToolValueProblem | null
  remove?: { label: string; onPress: () => void }
  busy?: boolean
  onCancel: () => void
  onDone: (values: string[]) => void
}) {
  const t = useMobileTranslation()
  useSheetPageTop(props.title)
  const [values, setValues] = useState(props.initial)
  const [shown, setShown] = useState(false)
  const fields = props.fields(values)
  const problem = props.problem?.(values) ?? null
  const ready =
    !props.busy &&
    problem === null &&
    fields.every(
      // A secret may be only spaces; a name may not.
      (field, index) => !field.required || (field.secret ? values[index] : values[index].trim())
    )
  const done = () => {
    if (ready) {
      props.onDone(values)
    }
  }
  return (
    <>
      <SheetHeader
        kind="form"
        title={props.title}
        cancel={{
          label: t('common.cancel', 'Cancel'),
          onPress: props.onCancel,
          disabled: props.busy
        }}
        confirm={{
          label: t('common.done', 'Done'),
          onPress: done,
          disabled: !ready || props.busy
        }}
      />
      <View className="gap-6 pt-4">
        {fields.map((field, index) => (
          <TextField
            key={field.label}
            label={fields.length > 1 ? field.label : undefined}
            accessibilityLabel={field.label}
            value={values[index]}
            onChangeText={(next) => setValues(values.map((v, i) => (i === index ? next : v)))}
            placeholder={field.placeholder}
            secureTextEntry={field.secret && !shown}
            keyboardType={field.url ? 'url' : undefined}
            maxLength={field.maxLength}
            // Typing after Done would be dropped when the save lands and the page closes.
            editable={!props.busy}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            autoFocus={index === 0}
            returnKeyType="done"
            onSubmitEditing={done}
            trailing={
              // A saved value never reaches the phone, so only a typed one can be shown.
              field.secret && values[index] ? (
                <MobileBotTextButton
                  label={shown ? t('bots.tools.hide', 'Hide') : t('bots.tools.show', 'Show')}
                  onPress={() => setShown(!shown)}
                />
              ) : undefined
            }
          />
        ))}
      </View>
      {problem ? <SettingsNote error>{problem.text}</SettingsNote> : null}
      {problem?.fix ? (
        <ListSection className="-mx-4">
          <ListRow
            title={problem.fix.label}
            onPress={() => setValues(problem.fix?.values ?? values)}
          />
        </ListSection>
      ) : null}
      {props.remove ? (
        <ListSection className="-mx-4">
          <ListRow title={props.remove.label} tone="destructive" onPress={props.remove.onPress} />
        </ListSection>
      ) : null}
    </>
  )
}
