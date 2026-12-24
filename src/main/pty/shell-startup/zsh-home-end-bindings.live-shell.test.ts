import { existsSync } from 'node:fs'
import { expect, it } from 'vitest'
import { shellScriptTest } from '../../providers/__tests__/shell-ready-framework/shell-script-test'

const ZSH = '/bin/zsh'

// The deferred hook only runs at a prompt, so start an interactive zsh through the generated wrapper.
async function readHomeEndBindings(zshrc: string, ostype = 'darwin25.0'): Promise<string> {
  const { stdout } = await shellScriptTest(
    `
    echo 'OSTYPE=${ostype}' > ~/.zshenv
    cat > ~/.zshrc <<'EOF'
${zshrc}
EOF

    # Run:
    export ZDOTDIR="\${functions_source[__orca_deferred_init]:h}"
    export ORCA_ORIG_ZDOTDIR="$HOME" ORCA_SHELL_FEATURES=codex
    ${ZSH} -l -i <<'EOF' >/dev/null
{ bindkey -M main '^[[H'; bindkey -M main '^[[F' } > ~/bindings
EOF
    cat ~/bindings
  `,
    { shell: ZSH }
  )
  return stdout
}

it.skipIf(!existsSync(ZSH))(
  'binds CSI Home/End in macOS zsh without replacing user bindings',
  async () => {
    const bound = '"^[[H" beginning-of-line\n"^[[F" end-of-line\n'
    const unbound = '"^[[H" undefined-key\n"^[[F" undefined-key\n'
    expect(await readHomeEndBindings('')).toBe(bound)
    expect(await readHomeEndBindings('bindkey -v')).toBe(bound)
    expect(await readHomeEndBindings("bindkey -e; bindkey '^[[H' kill-whole-line")).toBe(
      '"^[[H" kill-whole-line\n"^[[F" end-of-line\n'
    )
    // Without CSI bindings Esc is instant; adding one would make it wait for KEYTIMEOUT.
    expect(await readHomeEndBindings("bindkey -v; bindkey -rpM viins '^['")).toBe(unbound)
    expect(await readHomeEndBindings('', 'linux-gnu')).toBe(unbound)
  }
)
