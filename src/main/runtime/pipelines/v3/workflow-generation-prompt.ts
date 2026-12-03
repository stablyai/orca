import { encodePipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import { WorkflowAuthoringError } from '../../../../shared/pipelines/v3/workflow-authoring-contract'
import { emptyAuthoringSchema, type WorkflowAuthoringCatalog } from './workflow-authoring-catalog'

export function workflowAuthoringPrompt(description: string, catalog: WorkflowAuthoringCatalog) {
  const snapshot = encodePipelineJson({
    ...catalog,
    commands: catalog.commands.map(({ reference, ...command }) => ({
      ...command,
      releaseId: reference.key.id,
      version: reference.key.version,
      stageId: reference.stageId
    }))
  })
  if (Buffer.byteLength(snapshot, 'utf8') > 32_768) {
    throw new WorkflowAuthoringError({
      code: 'catalog_too_large',
      message: 'The project authoring catalog exceeds the model request limit.'
    })
  }
  return [
    'Design an editable Orca workflow from the supplied description. Return exactly one raw JSON object, without Markdown.',
    'Top-level fields: authoring={title,description,proposals:[]}, workflow={plan,operations,compilerProfile?,commands?} or null, missing=[{capability,description}]. Omit compilerProfile for ordinary Agent and workspace Command plans so Orca chooses it. For registered service operations use their exact profile ID as a string.',
    'Use only the exact compiler profiles, Chat model, published Commands and registered operation pins in the catalog. Never create executable shell steps, invent IDs or permissions, or use a proposal as a stage.',
    'Use a catalog action only when it performs the requested work. For a required action without a match, add a missing entry and an inert command proposal when possible. Keep a useful executable subset as an editable draft, or use workflow:null. Do not assign a missing external action to an Agent or substitute an unrelated action.',
    'A new inert command proposal has {id,kind:"command",title,description,$defs:{},inputSchema,outputSchema,implementation,dependencies:[],questions?:[],settings?:{cwd?,timeoutMs?,input?,result?}}. Always supply editable implementation: {kind:"argv",program,argv:[...]} for an executable with literal arguments, or {kind:"script",language,program,text,argv?:[...]} for an interpreter and script. program is an executable name, not a path. Never fill in invented paths or tokens. List real prerequisites as dependencies. Ask concise questions about critical missing specifics and include the implementation or checked portion that can be drafted now.',
    'Order proposals by execution. Use afterStageId for the ID of an existing stage or an earlier proposed predecessor. Attaching inserts on its successful transition. To insert before the existing entry stage use beforeStageId instead. A merge-request stage or proposal must follow successful tests when both are requested, including when a catalog command is already available.',
    'Commands run a pinned copy of the executable and optionally a script. The working directory defaults to the workspace root and the environment starts empty. For a tool whose launcher depends on its original install location (such as Flutter), use a small script and a required typed input for the actual launcher path instead of pinning the launcher itself. Use stdin-json for scripts consuming structured inputs, or typed argv entries {"input":"field"} for required script parameters. Never pass user data through shell interpolation. Use result:{kind:"exit"} for success/failure only; its output schema has required exitCode with {type:"integer",const:0}. For GitLab merge requests, identify the target branch, title source, existing pushed source branch and authentication setup. Do not invent these values or ask for secrets.',
    `Plan fields: {$defs,inputSchema,outputSchema,outputs,workspaceIsolation:"reuseRunWorkspace",completionPolicy:"workflow_complete",entryStageId,maxVisits,stages}. Use closed object schemas with properties, required and additionalProperties:false, or refs into $defs. Empty schema: ${encodePipelineJson(emptyAuthoringSchema)}`,
    'Inputs and outputs map each field to {from:"runInput",key,default?} or {from:"acceptedStage",stageId,visit:"causalLatest",key,default?}. A binding must satisfy its destination schema. Use {} for an empty map.',
    'Each stage has id, kind, maxVisits:1, inputs, inputSchema, outputSchema, acceptance:{ownerGate:boolean}, recovery:{unknown:"reconcile",interrupted:"ownerRetry"}, and edges:[{id,on:"accepted"|"failed",to:{stageId} or {end:"completed"|"failed"}}]. IDs are unique. Prefer a descriptive ID for each stage.',
    'An Agent (kind:"model") adds executor:{agent,model:{kind:"explicit",id},session:{kind:"fresh"}}, independent:boolean, evidenceProtocol:"pinned-chat@1", and prompt. operation adds target:{namespace,selector:"runWorkspace"}; place its exact {id,revision,digest} in workflow.operations[stageId]. Use its input schema and the result fields made public by its exports. Use operations:{} for workflows without registered operations.',
    'native-workflow@1: one owner-gated Agent, one visit, accepted edge to completed. Set resultMode:"completion" for a plain-text response with an empty output schema, or resultMode:"json" for typed output.',
    'native-workflow-mixed@1: fresh owner-gated JSON Agent, then one registered fixture.write-report operation binding at least one required field from the model. One visit per stage. Accepted edges advance and the operation ends completed. Failed deterministic edges may end failed.',
    'For every workspace Command, set workflow.commands[stageId] to the string id of the matching catalog.commands entry. Example: "commands":{"verify":"command-1"}. Copy its input and output schemas and shared definitions. Omit commands when there are no workspace Commands. Never return inline commands, reference objects, script pins, program paths or argument vectors in workflow.commands.',
    'native-workflow-command@1: one no-gate operation targeting {namespace:"workspace",selector:"runWorkspace"}, optionally preceded by one fresh model on the catalogued connection. The command ends completed on accepted. Use operations:{} and the catalog Command ID.',
    'native-workflow-composition@1: up to 32 acyclic Agent or workspace Command stages, with at least one Command. Either kind can start or finish. Use a catalog ID per Command and bind outputs of reachable stages. Give each Agent one unconditional accepted transition and use resultMode:"json" when typed output is required. Otherwise use resultMode:"completion" and an empty output schema.',
    'native-workflow-operations@1: one or two no-gate registered operation stages with run-input bindings and unconditional accepted edges. native-workflow-operations-conditions@1: two such stages, with the entry having an accepted when:{op:"present",key} or {op:"eq",key,value} or {op:"ge",key,value} edge to stage two, then an unconditional accepted fallback to completed.',
    'native-workflow-parallel-command@1: one entry parallel or foreach stage and no-gate child Commands using catalog IDs, with no child edges or bindings, plan maxVisits:1. Include concurrency and join:{acceptance:"all-complete",onFailure:"fail"|"hold",empty:"hold"}. A parallel has branches:[{key,inputKey,stageId,workspace:{kind:"current"|"isolated"}}]. A foreach has itemsInput,itemKey,body:{stageId,workspace:{kind:"current"|"isolated"}}, with maxItems on the input array schema. Its accepted edge ends completed.',
    `Project catalog: ${snapshot}`,
    `User description: ${encodePipelineJson(description)}`
  ].join('\n')
}
