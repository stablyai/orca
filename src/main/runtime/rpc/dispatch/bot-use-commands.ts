// The commands that are no use of any bot, whoever they name. Every other one is, unless it names only
// other bots and chats (bot-use-during-move.ts). bot-use-commands.test.ts fails for a command in neither.

/** What these change is no bot's, or stays on this computer when a bot moves: its workers and their mail,
 *  terminals and tabs, sign-ins and apps. `chatMove` is the move itself. */
const APART = [
  /^(accounts|acpRegistry|agentActivity|agentCliUpdate|agentHooks|agentTeams|artifacts|bitbucket)\./,
  /^(botShare|browser|chatMove|clipboard|computer|desktop|desktopBrowserBridge|diagnostics|emulator)\./,
  /^(environment|git|github|gitlab|google(?!\.bot\.)|host|hostedReview|jira|layout|linear|linkPreview)\./,
  /^(managedRuntime|managedServer|mcpServers|mobileAnnouncements|mobileRelay|mobileWeb|nativeChat)\./,
  /^(network|notifications|orcaAccount|orcad|orchestration|pairing|plugins|preflight|project)\./,
  /^(projectGroup|projectHostSetup|reference|repo|runtime|runtimeEnvironment|sharedBots|sidebarInputs)\./,
  /^(speech|ssh|stats|status|terminal|terminalDaemon|threads|ui|updater|usage|window|workspacePorts)\./,
  /^(workspaceCleanup(?!\.deleteOldOrcaChats$)|workspaceSpace|worktree(?!\.sleep$))\./,
  // An upload counts once the message with it is sent, a folder workspace once a bot has it.
  /^(agentSessionAttachment\.\w+|clientWrite\.answer|folderWorkspace\.create)$/,
  /^settings\.(mutateAgentLaunch|update|updatePRBotAuthorOverride|updateTerminalQuickCommands)$/,
  /^skills\.(autoUpdateBundledOrca|beginUpload|cancel(Install|Upload)|commitUpload|share|uploadChunk)$/
]

/** They leave the bot as it is, or note what somebody has read and how its picture looks. */
const READS = [
  /^agent\.(launchReplay|list|read|show|wait)$/,
  /^agentSession\.(accountUsage|acknowledgeAttention|agents|backgroundCommand|commands)$/,
  /^agentSession\.(continuationContext|conversationOutline|createSupport|currentRequests)$/,
  /^agentSession\.(earlierOperations|find|handoffStatus|history|hold|item|liveTextShown)$/,
  /^agentSession\.(mcpAppDocument|mcpAppReadResource|modelCatalog|options|readVisual|readVisualImage)$/,
  /^agentSession\.(release|restartLaunchSettled|restartResumable|reveal|rewindCheckpoint|signInEnv)$/,
  /^agentSession\.(subscribe(Availability|Status|TurnCompletions)?|toolCaller|unsubscribe)$/,
  /^agentSession\.workflowAgentTranscript$/,
  /^aiVault\.(listSessions|resolveSessionTitles|searchSessions|searchStatus)$/,
  /^aiVault\.prepareSession(Handoff|HandoffPrompt|Resume)$/,
  /^automation\.(list|runs|show)$/,
  /^bots\.(activity|agentChoices|asks|chatTree|connectors|deletePlan|list|resultPlaces|roster)$/,
  /^bots\.(access|links|work)\.list$/,
  /^bots\.(discord|github|lark|linear|plugin|slack|teams|telegram)\.state$/,
  /^bots\.(discord|lark|plugin|teams|telegram)\.people$/,
  /^bots\.(discord\.guilds|github\.users|linear\.members|slack\.members|teams\.offered)$/,
  /^bots\.composio\.(app|apps|connections|eventsStatus|status)$/,
  /^bots\.avatar\.(read|slackIcon\.(upload|wanted))$/,
  /^bots\.chats(\.(own|search|seen|unseen))?$/,
  /^bots\.groups\.(list|read|turnRows)$/,
  /^bots\.items\.(chatOpenTarget|list|show|owner\.(list|mark|opened|show))$/,
  /^bots\.(memory\.history|request\.outcome|tidyUp\.get|upNext\.(seen|unseen))$/,
  /^bots\.(offer\.reservation|share\.(review|status|view))$/,
  /^bots\.(googleSetup\.read|import\.sources|skillProjects\.scan)$/,
  /^bots\.(connect\.wait|lark\.hearsApps|plugin\.claimState|teams\.wait|telegram\.claimState)$/,
  /^bots\.tools\.(context|details|list|problems|signIn\.wait|signInStatus)$/,
  /^connector\.slackMirror\.status$/,
  /^files\.(browseServerDir|formatText|hostPathsExist|list|listAll|listMarkdownDocuments|open)$/,
  /^files\.(openDiff|pathsExist|read|readChatImage|readChunk|readDir|readDocPreview)$/,
  /^files\.(readDocPreviewChunk|readPreview|readTerminalArtifact(Chunk|Preview)?|saveAbort)$/,
  /^files\.(resolveTerminalPath|search|searchPaths|stat|statTerminalArtifact|unwatch|watch)$/,
  /^folderWorkspace\.(getPathStatus|list|show)$/,
  /^(markdown\.readTab|pairedServerAsks\.(list|servers)|session\.readTerminalScrollback)$/,
  /^session\.tabs\.(activate|list|listAll|move|movePaneToNewTab|openFile|terminalShellChoices)$/,
  /^session\.tabs\.(subscribe|subscribeAll|unsubscribe|unsubscribeAll|updatePaneLayout)$/,
  /^settings\.(get|getAgentLaunch|getTerminalQuickCommands)$/,
  /^skills\.(discover|getInstallProgress|listManagedInstalls|planBundledOrca|preview(Delete|Install))$/,
  /^webhooks\.(call|calls|card|check|list)$/
]

const answers = new Map<string, boolean>()

/** Whether a command is no use of any bot. Kept by name, as every command asks. */
export function usesNoBot(method: string): boolean {
  const known = answers.get(method) ?? [...APART, ...READS].some((name) => name.test(method))
  answers.set(method, known)
  return known
}
