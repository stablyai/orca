import type { RuntimeAzureDevOpsCommandsDeps } from '../azure-devops/azure-devops-repo-selector'
import { lazyInstance } from '../azure-devops/lazy-runtime-azure-devops-review-commands'
import type { RuntimeAzureBoardsCommands } from './runtime-azure-boards-commands'

type AzureBoardsCommandSurface = Pick<
  RuntimeAzureBoardsCommands,
  Exclude<keyof RuntimeAzureBoardsCommands, 'constructor'>
>

export class LazyRuntimeAzureBoardsCommands implements AzureBoardsCommandSurface {
  private readonly load: () => Promise<RuntimeAzureBoardsCommands>

  constructor(deps: RuntimeAzureDevOpsCommandsDeps) {
    this.load = lazyInstance(() =>
      import('./runtime-azure-boards-commands').then(
        ({ RuntimeAzureBoardsCommands: Ctor }) => new Ctor(deps)
      )
    )
  }

  getAzureBoardsConnection: AzureBoardsCommandSurface['getAzureBoardsConnection'] = async (
    ...args
  ) => (await this.load()).getAzureBoardsConnection(...args)

  getAzureBoardsWorkItem: AzureBoardsCommandSurface['getAzureBoardsWorkItem'] = async (...args) =>
    (await this.load()).getAzureBoardsWorkItem(...args)

  listAzureBoardsWorkItemComments: AzureBoardsCommandSurface['listAzureBoardsWorkItemComments'] =
    async (...args) => (await this.load()).listAzureBoardsWorkItemComments(...args)

  searchAzureBoardsWorkItems: AzureBoardsCommandSurface['searchAzureBoardsWorkItems'] = async (
    ...args
  ) => (await this.load()).searchAzureBoardsWorkItems(...args)

  listAzureBoardsAssignedWorkItems: AzureBoardsCommandSurface['listAzureBoardsAssignedWorkItems'] =
    async (...args) => (await this.load()).listAzureBoardsAssignedWorkItems(...args)

  listAzureBoardsTeams: AzureBoardsCommandSurface['listAzureBoardsTeams'] = async (...args) =>
    (await this.load()).listAzureBoardsTeams(...args)

  addAzureBoardsWorkItemComment: AzureBoardsCommandSurface['addAzureBoardsWorkItemComment'] =
    async (...args) => (await this.load()).addAzureBoardsWorkItemComment(...args)

  setAzureBoardsWorkItemState: AzureBoardsCommandSurface['setAzureBoardsWorkItemState'] = async (
    ...args
  ) => (await this.load()).setAzureBoardsWorkItemState(...args)

  setAzureBoardsWorkItemAssignee: AzureBoardsCommandSurface['setAzureBoardsWorkItemAssignee'] =
    async (...args) => (await this.load()).setAzureBoardsWorkItemAssignee(...args)
}
