import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type { PipelineJsonObject } from '../../../../shared/pipelines/v3/canonical-json'
import type {
  ParallelStageExtension,
  ParallelWorkspaceRequest
} from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import {
  canvasItemKey,
  jsonList,
  jsonObject,
  jsonString,
  newCanvasChild
} from './workflow-canvas-document'
import { CanvasChoice, CanvasTextField, canvasNumber } from './PipelineCanvasFields'

type ParallelBranch = Extract<ParallelStageExtension, { kind: 'parallel' }>['branches'][number]

export function CanvasParallelFields({
  kind,
  stage,
  childStages,
  onChange
}: {
  kind: ParallelStageExtension['kind']
  stage: PipelineJsonObject
  childStages: readonly (readonly [string, string])[]
  onChange: (update: PipelineJsonObject) => void
}) {
  const t = useTranslate()
  const join = jsonObject(stage.join)
  const branches = jsonList(stage.branches)
  const branchKeys = new Map<string, number>()
  const updateBranch = (index: number, update: PipelineJsonObject) =>
    onChange({
      branches: branches.map((item, i) => (i === index ? { ...jsonObject(item), ...update } : item))
    })
  const childFields = (member: PipelineJsonObject, update: (data: PipelineJsonObject) => void) => {
    const workspace = jsonObject(member.workspace)
    return (
      <>
        <CanvasChoice
          label={t('pipelines.canvas.childStage', 'Child stage')}
          value={jsonString(member.stageId)}
          options={childStages}
          required
          help={t(
            'pipelines.canvas.childStageHelp',
            'Required. Choose a Command or Agent stage defined in this workflow.'
          )}
          placeholder={t('pipelines.canvas.chooseChild', 'Choose a child stage')}
          onChange={(stageId) => update({ stageId })}
        />
        <CanvasChoice<ParallelWorkspaceRequest['kind']>
          label={t('pipelines.canvas.worktreePlacement', 'Worktree placement')}
          value={jsonString(workspace.kind)}
          help={t(
            'pipelines.canvas.worktreePlacementHelp',
            'Defaults to the run workspace. Isolation uses a managed local Git worktree at the pinned commit.'
          )}
          options={[
            ['current', t('pipelines.canvas.currentWorktree', 'Current run workspace')],
            ['isolated', t('pipelines.canvas.isolatedWorktree', 'Isolated worktree')]
          ]}
          onChange={(kind) => update({ workspace: { ...workspace, kind } })}
        />
      </>
    )
  }
  return (
    <>
      <section className="space-y-2 border-t pt-3">
        <h4 className="text-sm font-medium">
          {kind === 'foreach'
            ? t('pipelines.canvas.groupItems', 'Items and child stage')
            : t('pipelines.canvas.groupBranches', 'Branches')}
        </h4>
        <p className="text-xs text-muted-foreground">
          {kind === 'foreach'
            ? t(
                'pipelines.canvas.groupItemsHelp',
                'Run one child for each item in a bound input list, such as repositories to check.'
              )
            : t(
                'pipelines.canvas.groupBranchesHelp',
                'Add at least one branch, such as separate lint and build checks. Bind a stage input for each branch.'
              )}
        </p>
        {kind === 'foreach' ? (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <CanvasTextField
                label={t('pipelines.canvas.itemsInput', 'Items input')}
                value={jsonString(stage.itemsInput)}
                code
                required
                help={t(
                  'pipelines.canvas.itemsInputHelp',
                  'Required. Name of a bound array input with a maximum item count in its schema.'
                )}
                onChange={(itemsInput) => onChange({ itemsInput })}
              />
              <CanvasTextField
                label={t('pipelines.canvas.itemKey', 'Item key property')}
                value={jsonString(stage.itemKey)}
                code
                required
                help={t(
                  'pipelines.canvas.itemKeyHelp',
                  'Required. A field with a unique string for each item, such as id.'
                )}
                onChange={(itemKey) => onChange({ itemKey })}
              />
            </div>
            {childFields(jsonObject(stage.body), (update) =>
              onChange({ body: { ...jsonObject(stage.body), ...update } })
            )}
          </>
        ) : (
          <>
            {branches.map((value, index) => {
              const branch = jsonObject(value)
              const key = jsonString(branch.key)
              return (
                <div
                  key={canvasItemKey(branchKeys, key)}
                  className="space-y-2 rounded-md border p-3"
                >
                  <div className="grid gap-3 sm:grid-cols-2">
                    <CanvasTextField
                      label={t('pipelines.canvas.branchKey', 'Branch key')}
                      code
                      required
                      commitOnBlur
                      value={key}
                      help={t(
                        'pipelines.canvas.branchKeyHelp',
                        'Required. A unique branch name, such as lint.'
                      )}
                      onChange={(key) => updateBranch(index, { key })}
                    />
                    <CanvasTextField
                      label={t('pipelines.canvas.branchInput', 'Branch input')}
                      code
                      required
                      value={jsonString(branch.inputKey)}
                      help={t(
                        'pipelines.canvas.branchInputHelp',
                        'Required. Name of a bound object input for this branch.'
                      )}
                      onChange={(inputKey) => updateBranch(index, { inputKey })}
                    />
                  </div>
                  {childFields(branch, (update) => updateBranch(index, update))}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => onChange({ branches: branches.filter((_, i) => i !== index) })}
                  >
                    {t('pipelines.canvas.removeBranch', 'Remove branch')}
                  </Button>
                </div>
              )
            })}
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                const branch: ParallelBranch = {
                  ...newCanvasChild(childStages[0]?.[0] ?? ''),
                  key: `branch-${createNonSecureContextUuid()}`,
                  inputKey: ''
                }
                onChange({ branches: [...branches, branch] })
              }}
            >
              <Plus /> {t('pipelines.canvas.addBranch', 'Add branch')}
            </Button>
          </>
        )}
      </section>
      <section className="space-y-2 border-t pt-3">
        <h4 className="text-sm font-medium">
          {t('pipelines.canvas.groupExecution', 'Execution and join')}
        </h4>
        <p className="text-xs text-muted-foreground">
          {t(
            'pipelines.canvas.groupJoinHelp',
            'The group accepts a result after all children finish successfully.'
          )}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <CanvasTextField
            label={t('pipelines.canvas.concurrency', 'Concurrency')}
            number
            value={
              typeof stage.concurrency === 'number'
                ? stage.concurrency
                : jsonString(stage.concurrency)
            }
            help={t(
              'pipelines.canvas.concurrencyHelp',
              'Maximum children running at once. Defaults to one.'
            )}
            onChange={(value) => onChange({ concurrency: canvasNumber(value) })}
          />
          <CanvasChoice<ParallelStageExtension['join']['onFailure']>
            label={t('pipelines.canvas.joinFailure', 'Join on branch failure')}
            value={jsonString(join.onFailure)}
            help={t(
              'pipelines.canvas.joinFailureHelp',
              'Hold pauses for review. Fail follows the failure transition when one is defined.'
            )}
            options={[
              ['hold', t('pipelines.canvas.hold', 'Hold')],
              ['fail', t('pipelines.canvas.fail', 'Fail')]
            ]}
            onChange={(onFailure) => onChange({ join: { ...join, onFailure } })}
          />
          {kind === 'foreach' && (
            <CanvasChoice<ParallelStageExtension['join']['empty']>
              label={t('pipelines.canvas.joinEmpty', 'Join with no items')}
              value={jsonString(join.empty)}
              help={t(
                'pipelines.canvas.joinEmptyHelp',
                'Hold pauses for review when the list is empty. Accept completes the group.'
              )}
              options={[
                ['hold', t('pipelines.canvas.hold', 'Hold')],
                ['accept', t('pipelines.canvas.accept', 'Accept')]
              ]}
              onChange={(empty) => onChange({ join: { ...join, empty } })}
            />
          )}
        </div>
      </section>
    </>
  )
}
