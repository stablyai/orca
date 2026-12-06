import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { SHOW_MOBILE_PROJECT_METADATA_EDITORS } from '../task-list/mobile-tasks-options'
import { editableProjectFields, projectFieldValueLabel } from './mobile-tasks-project-fields'
import { Check } from 'lucide-react-native'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { Icon } from '../../ui/icon'
import { pressFillStyle } from '../../ui/press'
import { Text } from '../../ui/components/Text'
import { TextField } from '../../ui/components/TextField'
import { Button } from '../../ui/components/Button'
import { MobileTaskListHeader } from '../task-list/mobile-task-row'
import {
  DetailChipRow,
  DetailMutedText,
  DetailToggleChip
} from '../item-detail/mobile-tasks-detail-parts'

export function renderMobileTasksProjectFieldEditors(model: ConnectionPresentationModel) {
  const {
    uiColors,
    t,
    githubProjectTable,
    mutateProjectRowField,
    projectFieldDrafts,
    projectMutating,
    projectRowItem,
    setProjectFieldDrafts,
    setProjectRowDetailError
  } = model
  if (!projectRowItem) {
    return null
  }
  return SHOW_MOBILE_PROJECT_METADATA_EDITORS &&
    editableProjectFields(githubProjectTable).length > 0 ? (
    <View className="gap-2">
      <View className="-mx-4">
        <MobileTaskListHeader
          first={false}
          title={t('tasks.projectFieldEditors.projectFields', 'Project fields')}
        />
      </View>
      {editableProjectFields(githubProjectTable).map((field) => {
        const currentLabel = projectFieldValueLabel(projectRowItem, field)
        const currentValue = projectRowItem.fieldValuesByFieldId?.[field.id]
        const isEmpty =
          !currentValue ||
          (currentValue.kind === 'text' && !currentValue.text) ||
          (currentValue.kind === 'labels' && currentValue.labels.length === 0) ||
          (currentValue.kind === 'users' && currentValue.users.length === 0)
        const draftValue = projectFieldDrafts[field.id] ?? ''
        const saveTextField = (): void => {
          if (field.dataType === 'NUMBER') {
            const number = Number(draftValue)
            if (!Number.isFinite(number)) {
              setProjectRowDetailError(
                t('tasks.projectFieldEditors.invalidNumber', 'Enter a valid number.')
              )
              return
            }
            void mutateProjectRowField(projectRowItem, field, {
              kind: 'number',
              number
            })
            return
          }
          if (field.dataType === 'DATE') {
            const date = draftValue.trim()
            if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
              setProjectRowDetailError(
                t('tasks.projectFieldEditors.invalidDate', 'Enter a date as YYYY-MM-DD.')
              )
              return
            }
            void mutateProjectRowField(projectRowItem, field, { kind: 'date', date })
            return
          }
          void mutateProjectRowField(projectRowItem, field, {
            kind: 'text',
            text: draftValue
          })
        }
        return (
          <View key={field.id} className="gap-2 rounded-md bg-fill p-3">
            <View className="flex-row items-center justify-between gap-2">
              <Text variant="subhead" weight="semibold" className="min-w-0 flex-1">
                {field.name}
              </Text>
              <Text variant="subhead" tone="muted" numberOfLines={1} className="max-w-36">
                {currentLabel}
              </Text>
            </View>
            {field.dataType === 'SINGLE_SELECT' && field.kind === 'single-select' ? (
              <DetailChipRow>
                {field.options.map((option) => {
                  const fieldValue = projectRowItem.fieldValuesByFieldId?.[field.id]
                  const selected =
                    fieldValue?.kind === 'single-select' && fieldValue.optionId === option.id
                  return (
                    <DetailToggleChip
                      key={option.id}
                      label={option.name}
                      selected={selected}
                      disabled={projectMutating}
                      onPress={() =>
                        void mutateProjectRowField(projectRowItem, field, {
                          kind: 'single-select',
                          optionId: option.id
                        })
                      }
                    />
                  )
                })}
              </DetailChipRow>
            ) : field.dataType === 'ITERATION' && field.kind === 'iteration' ? (
              <View className="gap-1">
                {field.iterations.length === 0 ? (
                  <DetailMutedText>
                    {t('tasks.projectFieldEditors.noIterations', 'No iterations available.')}
                  </DetailMutedText>
                ) : (
                  field.iterations.map((iteration) => {
                    const fieldValue = projectRowItem.fieldValuesByFieldId?.[field.id]
                    const selected =
                      fieldValue?.kind === 'iteration' && fieldValue.iterationId === iteration.id
                    return (
                      <Pressable
                        key={iteration.id}
                        disabled={projectMutating}
                        accessibilityState={{ selected }}
                        onPress={() =>
                          void mutateProjectRowField(projectRowItem, field, {
                            kind: 'iteration',
                            iterationId: iteration.id
                          })
                        }
                      >
                        {({ pressed }) => (
                          <MotionSurface
                            className="flex-row items-center gap-2 rounded-sm px-3 py-3"
                            style={pressFillStyle(pressed, uiColors.fillPressed)}
                          >
                            <View className="min-w-0 flex-1 gap-0.5">
                              <Text>{iteration.title}</Text>
                              <DetailMutedText>
                                {iteration.completed
                                  ? t(
                                      'tasks.projectFieldEditors.completedIteration',
                                      'Completed · {{startDate}} · {{duration}}d',
                                      {
                                        startDate: iteration.startDate,
                                        duration: iteration.duration
                                      }
                                    )
                                  : t(
                                      'tasks.projectFieldEditors.upcomingIteration',
                                      'Current & upcoming · {{startDate}} · {{duration}}d',
                                      {
                                        startDate: iteration.startDate,
                                        duration: iteration.duration
                                      }
                                    )}
                              </DetailMutedText>
                            </View>
                            {selected ? (
                              <Icon icon={Check} size={20} color={uiColors.brandText} />
                            ) : null}
                          </MotionSurface>
                        )}
                      </Pressable>
                    )
                  })
                )}
              </View>
            ) : (
              <>
                <TextField
                  value={draftValue}
                  onChangeText={(next) =>
                    setProjectFieldDrafts((current) => ({
                      ...current,
                      [field.id]: next
                    }))
                  }
                  label={field.name}
                  placeholder={
                    field.dataType === 'DATE'
                      ? t('tasks.projectFieldEditors.datePlaceholder', 'YYYY-MM-DD')
                      : field.dataType === 'NUMBER'
                        ? t('tasks.projectFieldEditors.numberPlaceholder', 'Number')
                        : t('tasks.projectFieldEditors.textPlaceholder', 'Text')
                  }
                  keyboardType={field.dataType === 'NUMBER' ? 'numeric' : 'default'}
                  autoCapitalize="none"
                />
                <View className="items-start">
                  <Button
                    size="sm"
                    variant="secondary"
                    label={t('tasks.projectFieldEditors.saveField', 'Save field')}
                    disabled={projectMutating}
                    onPress={saveTextField}
                  />
                </View>
              </>
            )}
            <View className="items-start">
              <Button
                size="sm"
                variant="secondary"
                label={t('tasks.projectFieldEditors.clearField', 'Clear field')}
                disabled={projectMutating || isEmpty}
                onPress={() => void mutateProjectRowField(projectRowItem, field, null)}
              />
            </View>
          </View>
        )
      })}
    </View>
  ) : null
}
