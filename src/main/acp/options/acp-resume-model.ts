import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpSessionStarted } from '../protocol/acp-session-setup'
import { writeAcpSessionOption, type AcpOptionWriteBound } from './acp-session-option-write'
import type { AcpStructuredOptions } from './acp-structured-options'

export type AcpResumeModelResolver = (
  cursor: string | undefined,
  response: AcpSessionStarted['response'],
  options: Pick<AcpStructuredOptions, 'configOptions' | 'concreteModelId'>
) => { model: string; confirmed: boolean; confirmsWrite(fromConfig: boolean): boolean } | undefined

export async function restoreAcpResumeModel(
  connection: Pick<AcpStructuredConnection, 'kept' | 'setConfigOption' | 'setModel'>,
  options: AcpStructuredOptions,
  resumeModel: ReturnType<AcpResumeModelResolver>,
  bound: AcpOptionWriteBound
): Promise<string | undefined> {
  if (!resumeModel) {
    return undefined
  }
  const { model, confirmed, confirmsWrite } = resumeModel
  if (confirmed) {
    options.adoptResumeModel(model)
  } else if (!connection.kept) {
    const write = options.write('model', model)
    if (!write) {
      throw new Error(`${bound.agent} did not restore the saved model ${model}`)
    }
    options.notePick('model')
    await writeAcpSessionOption(connection, options, write, {
      ...bound,
      key: 'model',
      value: model
    })
    if (!confirmsWrite(write.method === 'config')) {
      throw new Error(`${bound.agent} did not restore the saved model ${model}`)
    }
  }
  return connection.kept ? undefined : model
}
