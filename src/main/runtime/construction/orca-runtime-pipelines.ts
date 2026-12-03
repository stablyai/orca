import { OrcaRuntimeWithClosedTabReopen } from '../session-tabs/reopen/closed-tab-reopen-runtime'
import { PipelineRuntime } from '../pipelines/pipeline-runtime'
import type { OrcaRuntimeService } from '../orca-runtime'

export abstract class OrcaRuntimeWithPipelines extends OrcaRuntimeWithClosedTabReopen {
  protected abstract get pipelineHost(): OrcaRuntimeService
  private _pipelineRuntime?: PipelineRuntime
  peekPipelineRuntime(): PipelineRuntime | undefined {
    return this._pipelineRuntime
  }
  get pipelineRuntime(): PipelineRuntime {
    return (this._pipelineRuntime ??= new PipelineRuntime(this.pipelineHost, (event) =>
      this.emitClientEvent(event)
    ))
  }
}
