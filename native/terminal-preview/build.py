"""Build the native terminal model for one Mac preview slice."""
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile
from urllib.parse import urlparse

HERE = Path(__file__).resolve().parent
PINS = json.loads((HERE / "inputs.json").read_text())


def run(args, *, cwd=None, env=None, seconds=180):
    subprocess.run(args, cwd=cwd, env=env, check=True, timeout=seconds)


def unpack(cache, name, url, digest, dest):
    archive = cache / name
    if not archive.exists():
        run(["curl", "-fsSL", "--retry", "3", "--connect-timeout", "12", "--max-time",
             "150", "--proto", "=https", "-o", archive, url], seconds=420)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != digest:
        archive.unlink()
        raise ValueError("Unexpected input digest for " + name)
    dest.mkdir(parents=True)
    run(["tar", "xf", archive, "--strip-components", "1", "-C", dest])


def build(work, cache, dest, arch):
    sdk, tools, deps, out = [work / d for d in ("sdk", "tools", "deps", "out")]
    compiler = "aarch64" if platform.machine() == "arm64" else "x86_64"
    version = PINS["zig"]
    url = f"https://ziglang.org/download/{version}/zig-{compiler}-macos-{version}.tar.xz"
    unpack(cache, "zig.tar.xz", url, PINS["compiler"][compiler], tools)
    unpack(cache, "sdk.tar.gz", PINS["source"]["url"], PINS["source"]["sha256"], sdk)
    for name, item in PINS["archives"].items():
        text = (sdk / item["manifest"]).read_text()
        entries = re.findall(r'\.url\s*=\s*"([^"]+)",\s*\.hash\s*=\s*"([-.\w]+)"', text)
        [(url, key)] = [pair for pair in entries if Path(urlparse(pair[0]).path).name == name]
        if not key[0].isalnum():
            raise ValueError("Invalid package key")
        unpack(cache, name, url, item["sha256"], deps / key)

    src = sdk / "src"
    for name, changes in json.loads((HERE / "overlay.json").read_text()).items():
        path = src / "terminal" / name
        lines = path.read_text().splitlines(True)
        for start, count, replacement in reversed(changes):
            lines[start - 1:start - 1 + count] = [replacement]
        path.write_text("".join(lines))

    bridge = (HERE / "resident.zig").read_text()
    symbols = re.findall(r"^export fn (\w+)\(", bridge, re.M)
    if len(symbols) != 7:
        raise ValueError("Native API has changed")
    root = src / "lib_vt.zig"
    root.rename(src / "base_vt.zig")
    root.write_text(bridge.replace('"lib_vt.zig"', '"base_vt.zig"'))

    environment = dict(os.environ, ZIG_GLOBAL_CACHE_DIR=str(work / "global"),
                       ZIG_LOCAL_CACHE_DIR=str(work / "local"), ZIG_LOCAL_ZON_CACHE_DIR=str(work / "zon"))
    target = "aarch64" if arch == "arm64" else "x86_64"
    run([tools / "zig", "build", "-j1", "--system", deps, "--prefix", out,
         f"-Dtarget={target}-macos.13.4", "-Dcpu=baseline", "-Doptimize=fast",
         "-Dapp-runtime=none", "-Demit-docs=false", "-Demit-exe=false", "-Demit-lib-vt=true",
         "-Dversion-string=1.4.1-dev", "-Demit-xcframework=false", "-Demit-macos-app=false"],
        cwd=sdk, env=environment, seconds=1000)
    [archive] = (out / "lib").glob("*.a")
    exports = work / "exports"
    exports.write_text("".join("_" + symbol + "\n" for symbol in symbols))
    lib = dest / "resident.dylib"
    run(["xcrun", "clang", "-arch", "arm64" if arch == "arm64" else "x86_64",
         "-mmacosx-version-min=13.4", "-dynamiclib", "-Wl,-all_load", "-Wl,-dead_strip",
         "-Wl,-S,-x", "-Wl,-exported_symbols_list," + str(exports), archive,
         "-install_name", "@rpath/resident.dylib", "-o", lib])
    names = subprocess.check_output(["nm", "-gjU", lib], text=True, timeout=30).splitlines()
    if sorted(names) != sorted(exports.read_text().splitlines()):
        raise ValueError("Missing terminal API exports")
    shutil.copyfile(sdk / "LICENSE", dest / "terminal-model-LICENSE")


if __name__ == "__main__":
    destination = Path(sys.argv[1]).resolve()
    cpu = sys.argv[2]
    if sys.platform != "darwin" or cpu not in ("arm64", "x64"):
        raise SystemExit("Expected a macOS release slice")
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        cache = Path(sys.argv[3]).resolve() if len(sys.argv) > 3 else Path(tmp)
        build(Path(tmp), cache, destination, cpu)
