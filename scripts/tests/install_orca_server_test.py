"""Offline integration tests for scripts/install-orca-server.sh.

All GitHub assets, the Orca CLI and systemctl are simulated. Never accesses network
or a real systemd manager; use a separate real-host smoke test before merging.
"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / 'install-orca-server.sh'

MOCK_CLI = r'''#!/usr/bin/env bash
set -eu
v='VERSION_PLACEHOLDER'
unit="$XDG_CONFIG_HOME/systemd/user/orca-serve.service"
status="$HOME/.stub-service-active"
if [[ ${1:-} == --version ]]; then printf '%s\n' "$v"; exit 0; fi
if [[ "${1:-} ${2:-} ${3:-}" == 'serve service install' ]]; then
  shift 3
  command_path=''; port=''; bind=''; pairing=''
  while (($#)); do
    case "$1" in
      --command) command_path="$2"; shift 2 ;;
      --port) port="$2"; shift 2 ;;
      --bind) bind="$2"; shift 2 ;;
      --pairing-address) pairing="$2"; shift 2 ;;
      --refuse-public) shift ;;
      *) echo "Unexpected flag: $1" >&2; exit 2 ;;
    esac
  done
  [[ -n $command_path && -n $port && -n $bind && -n $pairing ]] || exit 2
  [[ "${MOCK_SERVICE_FAIL_VERSION:-}" != "$v" ]] || exit 42
  [[ "${MOCK_SERVICE_FAIL_PORT:-}" != "$port" ]] || exit 42
  mkdir -p "$(dirname "$unit")"
  printf 'ExecStart=%s serve --port %s --bind %s --pairing-address %s --refuse-public\n' "$command_path" "$port" "$bind" "$pairing" > "$unit"
  touch "$status"
  printf '%s\n' "$v" >> "$HOME/.stub-service-installs"
  exit 0
fi
if [[ "${1:-} ${2:-} ${3:-}" == 'serve service uninstall' ]]; then
  rm -f "$status" "$unit"
  exit 0
fi
if [[ "${1:-} ${2:-} ${3:-}" == 'serve service status' ]]; then
  [[ -f $status ]] && echo active || echo inactive
  exit 0
fi
exit 31
'''

MOCK_CURL = r'''#!/usr/bin/env bash
set -eu
out=''; url=''
while (($#)); do
  case "$1" in
    -o|-H|--connect-timeout|--retry) if [[ $1 == -o ]]; then out="$2"; fi; shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
[[ -n $url && -n $out ]] || exit 44
if [[ "$url" == *'/releases/latest' ]]; then
  file="$MOCK_FIXTURES/$MOCK_LATEST_VERSION.json"
elif [[ "$url" == *'/releases/tags/v'* ]]; then
  tag="${url##*/}"; tag="${tag#v}"
  file="$MOCK_FIXTURES/$tag.json"
elif [[ "$url" == *'orca-server-sha256sums.txt' ]]; then
  version="${url#*/download/v}"; version="${version%%/*}"
  file="$MOCK_FIXTURES/$version.sums"
elif [[ "$url" == *'orca-server-linux-'*'.tar.gz' ]]; then
  version="${url#*/download/v}"; version="${version%%/*}"
  arch="${url##*orca-server-linux-}"; arch="${arch%.tar.gz}"
  file="$MOCK_FIXTURES/$version.$arch.tar.gz"
else
  echo "Unexpected curl URL $url" >&2; exit 45
fi
[[ -f $file ]] || exit 46
cp "$file" "$out"
'''

MOCK_SYSTEMCTL = r'''#!/usr/bin/env bash
set -eu
[[ "$1" == --user ]] || exit 50
shift
status="$HOME/.stub-service-active"
unit="$XDG_CONFIG_HOME/systemd/user/orca-serve.service"
case "${1:-}" in
  show-environment) exit 0 ;;
  show) [[ -f "$unit" ]] && cat "$unit"; exit 0 ;;
  is-active) [[ -f "$status" ]] ;;
  stop) rm -f "$status"; printf 'stop\n' >> "$HOME/.stub-service-events" ;;
  *) echo "Unexpected systemctl $*" >&2; exit 51 ;;
esac
'''

MOCK_UNAME = r'''#!/usr/bin/env bash
if [[ "${1:-}" == -m ]]; then echo "${MOCK_CPU_ARCH:-x86_64}"; else /usr/bin/uname "$@"; fi
'''

MOCK_ID = r'''#!/usr/bin/env bash
if [[ "${1:-}" == -u ]]; then echo 1000; else /usr/bin/id "$@"; fi
'''

class InstallerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='orca-installer-test-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.home = self.root / 'home'
        self.home.mkdir()
        self.commands = self.root / 'bin'
        self.commands.mkdir()
        self.fixtures = self.root / 'fixtures'
        self.fixtures.mkdir()
        for name, source in [('curl', MOCK_CURL), ('systemctl', MOCK_SYSTEMCTL),
                             ('id', MOCK_ID), ('uname', MOCK_UNAME), ('sleep', '#!/bin/sh\nexit 0\n')]:
            path = self.commands / name
            path.write_text(source)
            path.chmod(0o755)
        self.env = {**os.environ, 'HOME': str(self.home),
                    'XDG_CONFIG_HOME': str(self.home / '.config'),
                    'XDG_STATE_HOME': str(self.home / '.local/state'),
                    'MOCK_FIXTURES': str(self.fixtures),
                    'MOCK_LATEST_VERSION': '1.4.278',
                    'PATH': str(self.commands) + os.pathsep + os.environ['PATH']}
        self.release('1.4.278')
        self.release('1.4.279')
        self.release('1.4.280')

    @property
    def install(self):
        return self.home / '.local/opt/orca-server'

    def release(self, version, digest=True):
        package = self.root / f'pkg-{version}' / 'bundle' / 'bin'
        package.mkdir(parents=True, exist_ok=True)
        cli = package / 'orca-ide'
        cli.write_text(MOCK_CLI.replace('VERSION_PLACEHOLDER', version))
        cli.chmod(0o755)
        archive = self.fixtures / f'{version}.x64.tar.gz'
        with tarfile.open(archive, 'w:gz') as tf:
            tf.add(package.parent, arcname='bundle')
        sha = hashlib.sha256(archive.read_bytes()).hexdigest()
        shutil.copyfile(archive, self.fixtures / f'{version}.arm64.tar.gz')
        (self.fixtures / f'{version}.sums').write_text(f'{sha}  orca-server-linux-x64.tar.gz\n{sha}  orca-server-linux-arm64.tar.gz\n')
        release = {
            'tag_name': f'v{version}', 'draft': False, 'prerelease': False,
            'assets': [{'name': f'orca-server-linux-{arch}.tar.gz',
                        'browser_download_url': f'https://github.com/stablyai/orca/releases/download/v{version}/orca-server-linux-{arch}.tar.gz',
                        'digest': f'sha256:{sha}' if digest else None}
                       for arch in ('x64', 'arm64')]
        }
        (self.fixtures / f'{version}.json').write_text(json.dumps(release))
        return sha

    def run_installer(self, *args, success=True, extra_env=None):
        env = {**self.env, **(extra_env or {})}
        proc = subprocess.run(['bash', str(SCRIPT), *args], env=env,
                              text=True, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, timeout=25)
        if success and proc.returncode != 0:
            self.fail(f'installer failed ({args})\nstdout={proc.stdout}\nstderr={proc.stderr}')
        if not success and proc.returncode == 0:
            self.fail(f'installer unexpectedly succeeded ({args})\n{proc.stdout}')
        return proc

    def current(self):
        return os.readlink(self.install / 'current')

    def previous(self):
        return os.readlink(self.install / 'previous')

    def test_arm64_asset_selection(self):
        self.run_installer('--no-service', extra_env={'MOCK_CPU_ARCH': 'aarch64'})
        self.assertEqual(self.current(), 'releases/1.4.278')

    def test_rejects_tar_path_traversal_before_extraction(self):
        import io
        archive = self.fixtures / '1.4.280.x64.tar.gz'
        with tarfile.open(archive, 'w:gz') as tf:
            payload = b'nope'
            entry = tarfile.TarInfo('bundle/../../unsafe-file')
            entry.size = len(payload)
            tf.addfile(entry, io.BytesIO(payload))
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        release = json.loads((self.fixtures / '1.4.280.json').read_text())
        release['assets'][0]['digest'] = 'sha256:' + digest
        (self.fixtures / '1.4.280.json').write_text(json.dumps(release))
        self.run_installer('--version','1.4.280','--no-service', success=False)
        self.assertFalse((self.install / 'current').exists())

    def test_fresh_install_defaults_to_localhost_and_official_service(self):
        self.run_installer()
        self.assertEqual(self.current(), 'releases/1.4.278')
        self.assertTrue((self.home / '.stub-service-active').exists())
        unit = (self.home / '.config/systemd/user/orca-serve.service').read_text()
        self.assertIn('--bind 127.0.0.1', unit)
        self.assertIn('--refuse-public', unit)
        self.assertIn('current/bin/orca-ide', unit)
        self.assertEqual(os.readlink(self.home / '.local/bin/orca-ide'), str(self.install / 'current/bin/orca-ide'))
        self.assertEqual((self.home / '.stub-service-installs').read_text().splitlines(), ['1.4.278'])

    def test_repeat_is_noop_and_preserves_agent_processes(self):
        self.run_installer()
        self.run_installer()
        self.assertEqual((self.home / '.stub-service-installs').read_text().splitlines(), ['1.4.278'])
        self.assertFalse((self.home / '.stub-service-events').exists())

    def test_a_update_rollback_and_saved_private_bind(self):
        self.run_installer('--bind', '100.100.100.100', '--pairing-address', '100.100.100.100')
        self.run_installer('--version', '1.4.279')
        self.assertEqual(self.current(), 'releases/1.4.279')
        self.assertEqual(self.previous(), 'releases/1.4.278')
        self.assertIn('--bind 100.100.100.100', (self.home / '.config/systemd/user/orca-serve.service').read_text())
        self.run_installer('--rollback')
        self.assertEqual(self.current(), 'releases/1.4.278')
        self.assertEqual(self.previous(), 'releases/1.4.279')
        self.assertTrue((self.home / '.stub-service-active').exists())

    def test_checksum_mismatch_never_switches(self):
        self.run_installer()
        release = json.loads((self.fixtures / '1.4.279.json').read_text())
        release['assets'][0]['digest'] = 'sha256:' + '0' * 64
        (self.fixtures / '1.4.279.json').write_text(json.dumps(release))
        self.run_installer('--version', '1.4.279', success=False)
        self.assertEqual(self.current(), 'releases/1.4.278')
        self.assertTrue((self.home / '.stub-service-active').exists())

    def test_pinned_hash_failure_before_download_or_mutation(self):
        self.run_installer('--version', '1.4.279', '--sha256', '0' * 64, success=False)
        self.assertFalse((self.install / 'current').exists())

    def test_legacy_checksum_file_fallback(self):
        self.release('1.4.279', digest=False)
        self.run_installer('--version', '1.4.279', '--no-service')
        self.assertEqual(self.current(), 'releases/1.4.279')

    def test_service_failure_restores_old_binary(self):
        self.run_installer()
        self.run_installer('--version', '1.4.279', success=False,
                           extra_env={'MOCK_SERVICE_FAIL_VERSION': '1.4.279'})
        self.assertEqual(self.current(), 'releases/1.4.278')
        self.assertTrue((self.home / '.stub-service-active').exists())
        self.assertIn('1.4.278', (self.home / '.stub-service-installs').read_text().splitlines())

    def test_upgrade_backups_default_profile(self):
        self.run_installer()
        profile = self.home / '.config/orca'
        profile.mkdir(parents=True)
        (profile / 'important.txt').write_text('do not lose this')
        self.run_installer('--version', '1.4.279')
        backups = list((self.home / '.local/state/orca-server-installer/backups').glob('*.tar.gz'))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].stat().st_mode & 0o777, 0o600)
        with tarfile.open(backups[0]) as tf:
            content = tf.extractfile('orca/important.txt').read().decode()
        self.assertEqual(content, 'do not lose this')

    def test_no_service_installs_only_cli(self):
        self.run_installer('--no-service')
        self.assertTrue((self.install / 'current/bin/orca-ide').exists())
        self.assertFalse((self.home / '.stub-service-active').exists())
        self.run_installer()  # later service registration
        self.assertTrue((self.home / '.stub-service-active').exists())

    def test_refuses_unknown_service_even_if_inactive(self):
        unit = self.home / '.config/systemd/user/orca-serve.service'
        unit.parent.mkdir(parents=True)
        unit.write_text('ExecStart=/opt/orca-server/bin/orca-ide serve\n')
        proc = self.run_installer(success=False)
        self.assertIn('not managed by this installer', proc.stderr)
        self.assertFalse((self.install / 'current').exists())

    def test_failed_reconfiguration_restores_original_flags_and_rollback_history(self):
        self.run_installer('--bind', '100.64.1.20', '--pairing-address', '100.64.1.20')
        self.run_installer('--version', '1.4.279')
        self.assertEqual(self.previous(), 'releases/1.4.278')
        self.run_installer('--port', '6769', success=False,
                           extra_env={'MOCK_SERVICE_FAIL_PORT':'6769'})
        self.assertEqual(self.current(), 'releases/1.4.279')
        self.assertEqual(self.previous(), 'releases/1.4.278')
        unit = (self.home / '.config/systemd/user/orca-serve.service').read_text()
        self.assertIn('--port 6768', unit)
        self.assertIn('--bind 100.64.1.20', unit)
        self.assertTrue((self.home / '.stub-service-active').exists())

    def test_reconfiguring_only_port_preserves_bind_and_pairing(self):
        self.run_installer('--bind', '100.64.1.20', '--pairing-address', '100.64.1.20')
        self.run_installer('--port', '6769')
        unit = (self.home / '.config/systemd/user/orca-serve.service').read_text()
        self.assertIn('--port 6769', unit)
        self.assertIn('--bind 100.64.1.20', unit)
        self.assertIn('--pairing-address 100.64.1.20', unit)

    def test_initial_service_failure_removes_new_unit_and_links(self):
        self.run_installer(success=False, extra_env={'MOCK_SERVICE_FAIL_VERSION':'1.4.278'})
        self.assertFalse((self.home / '.stub-service-active').exists())
        self.assertFalse((self.home / '.config/systemd/user/orca-serve.service').exists())
        self.assertFalse((self.install / 'current').exists())

    def test_invalid_port_fails_without_install(self):
        self.run_installer('--port', '99999', success=False)
        self.assertFalse(self.install.exists())


if __name__ == '__main__':
    unittest.main(verbosity=2)
