import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { useEffect, useRef, useState } from 'react'
import { useScriptBreakpoints } from './use-script-breakpoints'
import type { editor } from 'monaco-editor'
import {
  Bug,
  ChevronDown,
  ChevronUp,
  CircleDot,
  Play,
  Square,
  StepForward,
  ArrowDownToLine,
  ArrowUpFromLine
} from 'lucide-react'
import type {
  DebugStep,
  ScriptPause,
  ScriptLaunch
} from '../../../../../shared/editor/script-debug'
import { splitWorktreeIdForFilesystem } from '../../../../../shared/worktree/id'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  parseRunConfiguration,
  parseScriptArguments,
  scriptRuntimes
} from '@/lib/terminal/quick-commands/run-configuration'
import './script-debug.css'

function parseEnvironment(raw: string) {
  const entries = raw.split('\n').filter((line) => line.trim())
  if (entries.some((line) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(line))) {
    return null
  }
  return Object.fromEntries(
    entries.map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
  )
}

export function ScriptDebugger({
  instance,
  file,
  fileId,
  relativePath,
  worktreeId
}: {
  instance: editor.IStandaloneCodeEditor
  file: string
  fileId: string
  relativePath: string
  worktreeId: string
}) {
  const t = useTranslate()
  const api = window.api.scriptDebug!
  const root = splitWorktreeIdForFilesystem(worktreeId)
  const dirty = useAppStoreKey('openFiles', (files) => {
    const opened = files.find((f) => f.id === fileId)
    return !opened || opened.isDirty || !!opened.externalMutation || !!opened.pendingOwnerMigration
  })
  const commands = useAppStoreKey('settings', (settings) => settings?.terminalQuickCommands)
  const python = /\.py$/i.test(file)
  const [expanded, setExpanded] = useState(false)
  const [runtime, setRuntime] = useState<ScriptLaunch['runtime']>(python ? 'python3' : 'node')
  const [cwd, setCwd] = useState(root?.worktreePath ?? '')
  const [args, setArgs] = useState('')
  const [env, setEnv] = useState('')
  const [paused, setPaused] = useState<ScriptPause | null>(null)
  const [running, setRunning] = useState(false)
  const [output, setOutput] = useState('')
  const session = useRef<string | null>(null)
  const { getLines, toggle } = useScriptBreakpoints(instance, expanded, session)
  const top = paused?.stack[0]
  const currentLine = top?.file === file ? top.line : undefined

  const unsubscribe = useRef<(() => void) | null>(null)
  function release() {
    unsubscribe.current?.()
    unsubscribe.current = null
    session.current = null
  }
  function listen() {
    unsubscribe.current = api.listen((id, event) => {
      if (session.current !== id) {
        return
      }
      if (event.type === 'pause') {
        setPaused(event.data)
      }
      if (event.type === 'output') {
        setOutput((text) => (text + event.text).slice(-32000))
      }
      if (event.type === 'exit') {
        release()
        setRunning(false)
        setPaused(null)
        setOutput(
          (text) =>
            `${text}\n${t('scriptDebug.exit', 'Exit code {{code}}', { code: event.code ?? '—' })}`
        )
      }
    })
  }
  useEffect(() => {
    return () => {
      if (session.current) {
        void api
          .control(session.current, 'stop')
          .catch((error) => console.error('[script-debug] Failed to stop script', error))
        release()
      }
    }
  }, [api])

  useEffect(() => {
    if (!expanded || !currentLine) {
      return
    }
    const decorations = instance.createDecorationsCollection([
      {
        range: {
          startLineNumber: currentLine,
          endLineNumber: currentLine,
          startColumn: 1,
          endColumn: 1
        },
        options: { isWholeLine: true, className: 'orca-script-paused' }
      }
    ])
    instance.revealLineInCenterIfOutsideViewport(currentLine)
    return () => decorations.clear()
  }, [expanded, currentLine, instance])

  const environment = parseEnvironment(env)
  const argv = parseScriptArguments(args)
  const valid = environment && cwd.trim() && argv
  async function start(debug: boolean) {
    if (session.current || dirty || !valid || !argv || !environment) {
      return
    }
    const id = createNonSecureContextUuid()
    session.current = id
    setRunning(true)
    setPaused(null)
    setOutput('')
    try {
      listen()
      await api.start({
        id,
        file,
        cwd,
        runtime,
        args: argv,
        env: environment,
        debug,
        breakpoints: getLines()
      })
    } catch (error) {
      if (session.current === id) {
        release()
        setRunning(false)
        setOutput(String(error))
      }
    }
  }
  async function control(action: DebugStep | 'stop') {
    const id = session.current
    if (!id) {
      return
    }
    try {
      await api.control(id, action)
      if (session.current === id && action === 'stop') {
        release()
        setRunning(false)
        setPaused(null)
      }
    } catch (error) {
      if (session.current === id) {
        if (action !== 'stop') {
          setPaused((current) => current ?? paused)
        }
        setOutput((text) => `${text}\n${String(error)}`.slice(-32000))
      }
    }
  }
  const profiles = (expanded && !running ? (commands ?? []) : []).flatMap((command) => {
    if (
      command.action === 'agent-prompt' ||
      (command.scope?.type === 'repo' && command.scope.repoId !== root?.repoId)
    ) {
      return []
    }
    const config = parseRunConfiguration(command.command)?.config
    if (!config || ![file, relativePath].includes(config.program.replace(/^\.\//, ''))) {
      return []
    }
    return [{ ...config, label: command.label, id: command.id }]
  })
  const actions = [
    ['continue', Play, t('scriptDebug.continue', 'Continue')],
    ['next', StepForward, t('scriptDebug.next', 'Step over')],
    ['in', ArrowDownToLine, t('scriptDebug.in', 'Step into')],
    ['out', ArrowUpFromLine, t('scriptDebug.out', 'Step out')]
  ] as const
  return (
    <div className="min-w-0 border-t border-border bg-background text-xs">
      <div className="flex flex-wrap items-center gap-1 px-2 py-1">
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <Bug />
          {t('scriptDebug.panel', 'Run and debug')}
          {expanded ? <ChevronDown /> : <ChevronUp />}
        </Button>
        {expanded && !running && (
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => toggle(instance.getPosition()?.lineNumber ?? 1)}
            >
              <CircleDot />
              {t('scriptDebug.breakpoint', 'Toggle breakpoint')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={dirty || !valid}
              onClick={() => void start(false)}
            >
              <Play />
              {t('runConfiguration.run', 'Run')}
            </Button>
            <Button size="sm" disabled={dirty || !valid} onClick={() => void start(true)}>
              <Bug />
              {t('scriptDebug.debug', 'Debug')}
            </Button>
          </>
        )}
        {running && (
          <>
            {paused &&
              actions.map(([action, Icon, label]) => (
                <Button
                  key={action}
                  variant="ghost"
                  size="sm"
                  title={label}
                  aria-label={label}
                  onClick={() => {
                    setPaused(null)
                    void control(action)
                  }}
                >
                  <Icon />
                </Button>
              ))}
            <Button size="sm" variant="ghost" onClick={() => void control('stop')}>
              <Square />
              {t('scriptDebug.stop', 'Stop')}
            </Button>
          </>
        )}
      </div>
      {expanded && (
        <div className="max-h-56 space-y-2 overflow-auto px-3 pb-2 scrollbar-sleek">
          {!running && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {profiles.map((profile) => (
                  <Button
                    key={profile.id}
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setArgs(profile.args)
                      setRuntime(profile.runtime)
                    }}
                  >
                    {profile.label}
                  </Button>
                ))}
                {python && (
                  <Select
                    value={runtime}
                    onValueChange={(v) => {
                      if (v === 'python' || v === 'python3') {
                        setRuntime(v)
                      }
                    }}
                  >
                    <SelectTrigger aria-label={t('runConfiguration.runtime', 'Runtime')}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {scriptRuntimes
                        .filter((name) => name !== 'node')
                        .map((name) => (
                          <SelectItem key={name} value={name}>
                            {name}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                )}
                <label className="min-w-32 flex-1">
                  {t('runConfiguration.args', 'Arguments')}
                  <Input value={args} onChange={(e) => setArgs(e.target.value)} />
                </label>
                <label className="min-w-40 flex-1">
                  {t('scriptDebug.cwd', 'Working directory')}
                  <Input value={cwd} onChange={(e) => setCwd(e.target.value)} />
                </label>
                <label className="min-w-40 flex-1">
                  {t('scriptDebug.env', 'Environment variables')}
                  <Textarea
                    variant="code"
                    className="min-h-9"
                    rows={2}
                    placeholder={t('scriptDebug.example', 'KEY=value')}
                    value={env}
                    onChange={(e) => setEnv(e.target.value)}
                  />
                </label>
              </div>
              {dirty ? (
                <p>{t('scriptDebug.save', 'Save the file before running.')}</p>
              ) : (
                !valid && (
                  <p className="text-destructive">
                    {t(
                      'scriptDebug.invalid',
                      'Check the arguments, working directory and KEY=value lines.'
                    )}
                  </p>
                )
              )}
            </>
          )}
          {paused && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <strong>{t('scriptDebug.variables', 'Local variables')}</strong>
                <pre className="whitespace-pre-wrap break-all">{paused.variables.join('\n')}</pre>
              </div>
              <div>
                <strong>{t('scriptDebug.stack', 'Call stack')}</strong>
                <pre
                  className="whitespace-pre-wrap break-all"
                  title={paused.stack.map((frame) => frame.file).join('\n')}
                >
                  {paused.stack
                    .map(
                      (frame) => `${frame.name} · ${frame.file.split(/[\\/]/).pop()}:${frame.line}`
                    )
                    .join('\n')}
                </pre>
              </div>
            </div>
          )}
          {output && (
            <pre className="whitespace-pre-wrap break-all rounded-md bg-muted p-2">{output}</pre>
          )}
        </div>
      )}
    </div>
  )
}
